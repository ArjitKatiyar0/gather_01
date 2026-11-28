import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { createEventHub } from "../server/events.js";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be configured for the Vercel deployment.");
}

const rootDirectory = fileURLToPath(new URL("../", import.meta.url));
const db = openDatabase(path.join(rootDirectory, "data", "gather.sqlite"), {
  seed: process.env.SEED_DEMO_DATA === "true"
});

const app = createApp({
  db,
  events: createEventHub(),
  production: true,
  demoAccountAvailable: process.env.SEED_DEMO_DATA === "true",
  blobUploadsEnabled: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
  serveStatic: false
});

export default app;
