import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import multer from "multer";
import { del } from "@vercel/blob";
import { HttpError } from "./errors.js";

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const ALLOWED_MEDIA_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/webm"];
export const IMAGE_MEDIA_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const allowedTypes = new Set(ALLOWED_MEDIA_TYPES);
const imageTypes = new Set(IMAGE_MEDIA_TYPES);

export function createMediaUpload({ imagesOnly = false, maxFileBytes = MAX_MEDIA_BYTES } = {}) {
  const acceptedTypes = imagesOnly ? imageTypes : allowedTypes;
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxFileBytes, files: 1, fields: 1, parts: 2 },
    fileFilter(request, file, callback) {
      if (!acceptedTypes.has(file.mimetype)) {
        callback(new HttpError(
          415,
          "UNSUPPORTED_MEDIA_TYPE",
          imagesOnly
            ? "Choose a JPEG, PNG, GIF, or WebP image."
            : "Choose a JPEG, PNG, GIF, or WebP image, or an MP4 or WebM video."
        ));
        return;
      }
      callback(null, true);
    }
  });
}

function detectMediaType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: "image/jpeg", extension: "jpg" };
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: "image/png", extension: "png" };
  }
  const gifHeader = buffer.subarray(0, 6).toString("ascii");
  if (gifHeader === "GIF87a" || gifHeader === "GIF89a") {
    return { mime: "image/gif", extension: "gif" };
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF"
      && buffer.toString("ascii", 8, 12) === "WEBP") {
    return { mime: "image/webp", extension: "webp" };
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp") {
    return { mime: "video/mp4", extension: "mp4" };
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
    return { mime: "video/webm", extension: "webm" };
  }
  return null;
}

export async function persistMedia(file, directory) {
  if (!file) return null;
  const detected = detectMediaType(file.buffer);
  if (!detected || detected.mime !== file.mimetype) {
    throw new HttpError(415, "INVALID_MEDIA", "That file is not a supported image or video.");
  }

  await fs.mkdir(directory, { recursive: true });
  const filename = `${randomUUID()}.${detected.extension}`;
  const storagePath = path.join(directory, filename);
  await fs.writeFile(storagePath, file.buffer, { flag: "wx" });
  return {
    url: `/uploads/${filename}`,
    type: detected.mime,
    storagePath,
    remote: false
  };
}

export async function validateBlobMedia(reference) {
  const { url, type } = reference ?? {};
  if (typeof url !== "string" || typeof type !== "string" || !allowedTypes.has(type)) {
    throw new HttpError(400, "INVALID_MEDIA", "Choose a supported image or video upload.");
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new HttpError(400, "INVALID_MEDIA", "That upload URL is invalid.");
  }
  if (parsedUrl.protocol !== "https:" || !/^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/i.test(parsedUrl.hostname)
      || parsedUrl.username || parsedUrl.password) {
    throw new HttpError(400, "INVALID_MEDIA", "That upload is not from the configured media store.");
  }

  const response = await fetch(parsedUrl, { headers: { Range: "bytes=0-31" } });
  if (!response.ok) {
    throw new HttpError(400, "INVALID_MEDIA", "The uploaded file could not be verified.");
  }
  const detected = detectMediaType(Buffer.from(await response.arrayBuffer()));
  if (!detected || detected.mime !== type) {
    throw new HttpError(415, "INVALID_MEDIA", "That file is not a supported image or video.");
  }
  return { url, type, storagePath: url, remote: true };
}

export async function deleteMedia(media) {
  if (!media) return;
  if (media.remote) {
    await del(media.url);
    return;
  }
  await fs.unlink(media.storagePath);
}

export async function deleteMediaUrl(url, directory) {
  if (typeof url !== "string") return;
  if (/^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url)) {
    await del(url);
    return;
  }
  const filename = /^\/uploads\/([a-f0-9-]{36}\.(?:jpg|png|gif|webp))$/i.exec(url)?.[1];
  if (filename) await fs.unlink(path.join(directory, filename));
}
