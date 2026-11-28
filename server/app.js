import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { createAuthMiddleware, requireSameOrigin } from "./auth-middleware.js";
import { errorHandler, HttpError } from "./errors.js";
import { createAuthRouter } from "./routes/auth.js";
import { createFeedRouter } from "./routes/feed.js";

const publicDirectory = fileURLToPath(new URL("../public/", import.meta.url));

export function createApp({
  db,
  events,
  production = false,
  demoAccountAvailable = false,
  mediaDirectory = path.resolve("data/uploads"),
  staticDirectory = publicDirectory
}) {
  const app = express();
  app.locals.mediaDirectory = mediaDirectory;
  app.disable("x-powered-by");
  if (production) app.set("trust proxy", 1);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", "data:"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"]
      }
    }
  }));
  app.use(express.json({ limit: "16kb", strict: true }));
  app.use((request, response, next) => {
    request.body ??= {};
    next();
  });
  app.use(cookieParser());
  app.use(createAuthMiddleware(db));

  app.get("/api/health", (request, response) => {
    db.prepare("SELECT 1").get();
    response.json({ status: "ok" });
  });
  app.get("/api/config", (request, response) => {
    response.json({ demoAccountAvailable });
  });

  const api = express.Router();
  api.use(requireSameOrigin);

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many sign-in attempts. Try again later." } }
  });
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "You’re doing that a little too quickly. Try again soon." } }
  });

  api.get("/events", (request, response) => {
    response.status(200);
    response.set({
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream",
      "X-Accel-Buffering": "no"
    });
    response.flushHeaders();
    response.write("retry: 3000\n: connected\n\n");

    const unsubscribe = events.subscribe(message => response.write(message));
    const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), 25_000);
    heartbeat.unref();
    response.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  api.use("/auth/register", authLimiter);
  api.use("/auth/login", authLimiter);
  api.use(["/auth/profile", "/auth/profile/avatar", "/auth/settings", "/auth/password"], writeLimiter);
  api.use("/auth", createAuthRouter(db, { secureCookie: production }));
  api.use(["/posts", "/stories"], (request, response, next) => {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") {
      next();
      return;
    }
    writeLimiter(request, response, next);
  });
  api.use("/", createFeedRouter(db, events));
  api.use((request, response, next) => {
    next(new HttpError(404, "NOT_FOUND", "That API endpoint does not exist."));
  });
  app.use("/api", api);

  fs.mkdirSync(mediaDirectory, { recursive: true });
  app.use("/uploads", express.static(mediaDirectory, {
    dotfiles: "deny",
    fallthrough: true,
    index: false,
    maxAge: production ? "1d" : 0,
    immutable: production,
    setHeaders(response) {
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Content-Disposition", "inline");
    }
  }));
  app.use(express.static(staticDirectory, {
    index: "index.html",
    maxAge: production ? "1h" : 0,
    setHeaders(response, filename) {
      if (path.basename(filename) === "index.html") {
        response.setHeader("Cache-Control", "no-cache");
      }
    }
  }));
  app.use((request, response, next) => {
    if (request.method === "GET" && !request.path.startsWith("/api/") && request.accepts("html")) {
      response.sendFile(path.join(staticDirectory, "index.html"), error => {
        if (error) next(error);
      });
      return;
    }
    next(new HttpError(404, "NOT_FOUND", "This page could not be found."));
  });
  app.use(errorHandler);

  return app;
}
