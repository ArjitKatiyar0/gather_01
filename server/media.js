import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import multer from "multer";
import { HttpError } from "./errors.js";

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const allowedTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/webm"]);
const imageTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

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
    storagePath
  };
}
