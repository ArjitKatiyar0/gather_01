import "dotenv/config";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";
import { createEventHub } from "./events.js";

const rootDirectory = fileURLToPath(new URL("../", import.meta.url));
const databasePath = process.env.DATABASE_PATH ?? path.join(rootDirectory, "data", "gather.sqlite");
const mediaDirectory = process.env.MEDIA_PATH ?? path.join(rootDirectory, "data", "uploads");
const port = Number.parseInt(process.env.PORT ?? "3000", 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port.");
}

const production = process.env.NODE_ENV === "production";
const seedDemo = process.env.SEED_DEMO_DATA === "true"
  || (!production && process.env.SEED_DEMO_DATA !== "false");
const db = openDatabase(databasePath, { seed: seedDemo });
const events = createEventHub();
const app = createApp({
  db,
  events,
  production,
  demoAccountAvailable: seedDemo,
  mediaDirectory
});
const server = http.createServer(app);

const maintenance = setInterval(() => {
  const now = new Date().toISOString();
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  db.prepare("DELETE FROM stories WHERE expires_at <= ?").run(now);
}, 60 * 60 * 1000);
maintenance.unref();

server.listen(port, "0.0.0.0", () => {
  console.log(`Gather is listening on port ${port} (${production ? "production" : "development"}).`);
  if (seedDemo) console.log("Demo sign-in: demo@gather.local / GatherDemo2026!");
});

function shutdown(signal) {
  console.log(`${signal} received; closing Gather.`);
  clearInterval(maintenance);
  server.close(error => {
    db.close();
    if (error) {
      console.error("Could not close the HTTP server cleanly:", error);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
