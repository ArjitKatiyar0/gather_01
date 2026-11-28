import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import { requireAuth } from "../auth-middleware.js";
import { HttpError } from "../errors.js";
import {
  createMediaUpload,
  deleteMedia,
  deleteMediaUrl,
  MAX_AVATAR_BYTES,
  persistMedia,
  validateBlobMedia
} from "../media.js";

const SESSION_DAYS = 14;
const COOKIE_NAME = "gather_session";
const avatarUpload = createMediaUpload({ imagesOnly: true, maxFileBytes: MAX_AVATAR_BYTES });

function parseAvatarUpload(request, response, next) {
  avatarUpload.single("avatar")(request, response, error => {
    if (error?.code === "LIMIT_FILE_SIZE") {
      next(new HttpError(413, "MEDIA_TOO_LARGE", "Profile pictures must be 5 MB or smaller."));
      return;
    }
    next(error);
  });
}

function publicUser(user) {
  const initials = user.display_name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part[0])
    .join("")
    .toUpperCase();
  return {
    id: user.id,
    name: user.display_name,
    email: user.email,
    initials,
    color: user.avatar_color,
    avatarUrl: user.avatar_url ?? null,
    bio: user.bio ?? "",
    theme: user.theme ?? "system",
    liveUpdates: Boolean(user.live_updates ?? 1)
  };
}

async function setSession(db, user, response, secureCookie) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(tokenHash, user.id, expiresAt);
  response.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000
  });
  return publicUser(user);
}

export function createAuthRouter(db, { secureCookie }) {
  const router = Router();
  const findByEmail = db.prepare("SELECT * FROM users WHERE email = ?");

  router.get("/me", (request, response) => {
    response.json({ user: request.user ? publicUser(request.user) : null });
  });

  router.post("/register", async (request, response) => {
    const name = typeof request.body.name === "string" ? request.body.name.trim() : "";
    const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";
    const password = typeof request.body.password === "string" ? request.body.password : "";

    if (name.length < 2 || name.length > 40) {
      throw new HttpError(400, "INVALID_NAME", "Your name must be between 2 and 40 characters.");
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new HttpError(400, "INVALID_EMAIL", "Enter a valid email address.");
    }
    if (password.length < 10 || Buffer.byteLength(password, "utf8") > 72) {
      throw new HttpError(400, "INVALID_PASSWORD", "Use a password of 10–72 bytes.");
    }
    if (await findByEmail.get(email)) {
      throw new HttpError(409, "EMAIL_TAKEN", "An account with that email already exists.");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = {
      id: randomUUID(),
      display_name: name,
      email,
      password_hash: passwordHash,
      avatar_color: "#8f78d6"
    };
    await db.prepare(`
      INSERT INTO users (id, display_name, email, password_hash, avatar_color)
      VALUES (?, ?, ?, ?, ?)
    `).run(user.id, user.display_name, user.email, user.password_hash, user.avatar_color);
    response.status(201).json({ user: await setSession(db, user, response, secureCookie) });
  });

  router.post("/login", async (request, response) => {
    const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";
    const password = typeof request.body.password === "string" ? request.body.password : "";
    const user = await findByEmail.get(email);

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "That email and password combination was not found.");
    }

    response.json({ user: await setSession(db, user, response, secureCookie) });
  });

  router.put("/profile", requireAuth, async (request, response) => {
    const name = typeof request.body.name === "string" ? request.body.name.trim() : "";
    const bio = typeof request.body.bio === "string" ? request.body.bio.trim() : "";
    const color = request.body.color;
    const colors = new Set(["#8f78d6", "#d79182", "#7199a6", "#c49b62", "#7d9a77", "#d27d8b"]);
    if (name.length < 2 || name.length > 40) {
      throw new HttpError(400, "INVALID_NAME", "Your name must be between 2 and 40 characters.");
    }
    if (bio.length > 160) {
      throw new HttpError(400, "INVALID_BIO", "Your bio must be 160 characters or fewer.");
    }
    if (!colors.has(color)) {
      throw new HttpError(400, "INVALID_COLOR", "Choose a profile color from the available options.");
    }
    await db.prepare("UPDATE users SET display_name = ?, bio = ?, avatar_color = ? WHERE id = ?")
      .run(name, bio, color, request.user.id);
    const user = await db.prepare("SELECT * FROM users WHERE id = ?").get(request.user.id);
    response.json({ user: publicUser(user) });
  });

  router.put("/profile/avatar", requireAuth, parseAvatarUpload, async (request, response) => {
    if (!request.file && !request.body.media) {
      throw new HttpError(400, "INVALID_INPUT", "Choose a profile picture to upload.");
    }

    const media = request.file
      ? await persistMedia(request.file, request.app.locals.mediaDirectory)
      : await validateBlobMedia(request.body.media);
    try {
      await db.prepare("UPDATE users SET avatar_url = ? WHERE id = ?").run(media.url, request.user.id);
    } catch (error) {
      await deleteMedia(media);
      throw error;
    }

    if (request.user.avatar_url && request.user.avatar_url !== media.url) {
      try {
        await deleteMediaUrl(request.user.avatar_url, request.app.locals.mediaDirectory);
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.error("Could not remove the previous profile picture.", error);
        }
      }
    }

    const user = await db.prepare("SELECT * FROM users WHERE id = ?").get(request.user.id);
    response.json({ user: publicUser(user) });
  });

  router.put("/settings", requireAuth, async (request, response) => {
    const { theme, liveUpdates } = request.body;
    if (!["light", "dark", "system"].includes(theme) || typeof liveUpdates !== "boolean") {
      throw new HttpError(400, "INVALID_SETTINGS", "Choose a valid appearance and live feed setting.");
    }
    await db.prepare("UPDATE users SET theme = ?, live_updates = ? WHERE id = ?")
      .run(theme, db.isPostgres ? liveUpdates : Number(liveUpdates), request.user.id);
    const user = await db.prepare("SELECT * FROM users WHERE id = ?").get(request.user.id);
    response.json({ user: publicUser(user) });
  });

  router.put("/password", requireAuth, async (request, response) => {
    const currentPassword = typeof request.body.currentPassword === "string"
      ? request.body.currentPassword
      : "";
    const newPassword = typeof request.body.newPassword === "string" ? request.body.newPassword : "";
    const user = await db.prepare("SELECT password_hash FROM users WHERE id = ?").get(request.user.id);
    if (!(await bcrypt.compare(currentPassword, user.password_hash))) {
      throw new HttpError(401, "INVALID_PASSWORD", "Your current password is incorrect.");
    }
    if (newPassword.length < 10 || Buffer.byteLength(newPassword, "utf8") > 72) {
      throw new HttpError(400, "INVALID_PASSWORD", "Use a new password of 10–72 bytes.");
    }
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, request.user.id);
    response.json({ updated: true });
  });

  router.post("/logout", async (request, response) => {
    const token = request.cookies?.[COOKIE_NAME];
    if (token) {
      const tokenHash = createHash("sha256").update(token).digest("hex");
      await db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    }
    response.clearCookie(COOKIE_NAME, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: "lax",
      path: "/"
    });
    response.status(204).end();
  });

  return router;
}

export { publicUser };
