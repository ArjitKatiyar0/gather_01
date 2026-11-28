import { createHash } from "node:crypto";
import { HttpError } from "./errors.js";

export function createAuthMiddleware(db) {
  const findSession = db.prepare(`
    SELECT users.id, users.display_name, users.email, users.avatar_color, users.avatar_url,
      users.bio, users.theme, users.live_updates
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `);

  return async function loadUser(request, response, next) {
    const token = request.cookies?.gather_session;
    if (!token) {
      request.user = null;
      next();
      return;
    }

    const tokenHash = createHash("sha256").update(token).digest("hex");
    try {
      request.user = await findSession.get(tokenHash, new Date().toISOString()) ?? null;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireAuth(request, response, next) {
  if (!request.user) {
    next(new HttpError(401, "AUTH_REQUIRED", "Sign in to do that."));
    return;
  }
  next();
}

export function requireSameOrigin(request, response, next) {
  const origin = request.get("origin");
  if (!origin) {
    next();
    return;
  }

  try {
    if (new URL(origin).host === request.get("host")) {
      next();
      return;
    }
  } catch {
    next(new HttpError(403, "INVALID_ORIGIN", "This request origin is not allowed."));
    return;
  }

  next(new HttpError(403, "INVALID_ORIGIN", "This request origin is not allowed."));
}
