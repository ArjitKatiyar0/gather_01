import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import Database from "better-sqlite3";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../server/app.js";
import { createPostgresDatabase, openDatabase } from "../server/db.js";
import { createEventHub } from "../server/events.js";
import { validateBlobMedia } from "../server/media.js";

let server;
let db;
let baseUrl;
let temporaryDirectory;

before(async () => {
  temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "gather-test-"));
  db = openDatabase(path.join(temporaryDirectory, "test.sqlite"));
  server = createApp({
    db,
    events: createEventHub(),
    mediaDirectory: path.join(temporaryDirectory, "uploads")
  }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  db?.close();
  if (temporaryDirectory) fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

async function request(route, { method = "GET", body, cookie, origin } = {}) {
  const headers = new Headers();
  const isFormData = body instanceof FormData;
  if (body !== undefined && !isFormData) headers.set("Content-Type", "application/json");
  if (cookie) headers.set("Cookie", cookie);
  if (origin) headers.set("Origin", origin);
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body)
  });
  const payload = response.status === 204 ? null : await response.json();
  const setCookie = response.headers.getSetCookie?.()[0]?.split(";")[0] ?? null;
  return { response, payload, setCookie };
}

test("health, authentication, and persistent feed interactions", async () => {
  const health = await request("/api/health");
  assert.equal(health.response.status, 200);
  assert.deepEqual(health.payload, { status: "ok" });

  const unauthorized = await request("/api/posts", {
    method: "POST",
    body: { text: "A private moment" }
  });
  assert.equal(unauthorized.response.status, 401);
  assert.equal(unauthorized.payload.error.code, "AUTH_REQUIRED");
  assert.equal((await request("/api/profile")).response.status, 401);

  const registration = await request("/api/auth/register", {
    method: "POST",
    body: { name: "Test User", email: "test@example.com", password: "A-strong-test-password" }
  });
  assert.equal(registration.response.status, 201);
  assert.equal(registration.payload.user.name, "Test User");
  assert.ok(registration.setCookie?.startsWith("gather_session="));
  const cookie = registration.setCookie;
  assert.match(registration.response.headers.getSetCookie()[0], /HttpOnly/i);
  assert.match(registration.response.headers.getSetCookie()[0], /SameSite=Lax/i);

  const session = await request("/api/auth/me", { cookie });
  assert.equal(session.payload.user.email, "test@example.com");
  assert.equal(session.payload.user.liveUpdates, true);

  const updatedProfile = await request("/api/auth/profile", {
    method: "PUT",
    cookie,
    body: { name: "Test Gather User", bio: "Sharing small moments.", color: "#7199a6" }
  });
  assert.equal(updatedProfile.response.status, 200);
  assert.equal(updatedProfile.payload.user.name, "Test Gather User");
  assert.equal(updatedProfile.payload.user.bio, "Sharing small moments.");
  assert.equal(updatedProfile.payload.user.color, "#7199a6");

  const updatedSettings = await request("/api/auth/settings", {
    method: "PUT",
    cookie,
    body: { theme: "dark", liveUpdates: false }
  });
  assert.equal(updatedSettings.response.status, 200);
  assert.equal(updatedSettings.payload.user.theme, "dark");
  assert.equal(updatedSettings.payload.user.liveUpdates, false);
  const savedAccountSettings = await request("/api/auth/me", { cookie });
  assert.equal(savedAccountSettings.payload.user.theme, "dark");
  assert.equal(savedAccountSettings.payload.user.liveUpdates, false);

  const profileDashboard = await request("/api/profile", { cookie });
  assert.equal(profileDashboard.response.status, 200);
  assert.equal(profileDashboard.payload.user.bio, "Sharing small moments.");
  assert.equal(profileDashboard.payload.stats.posts, 0);

  const publicProfile = await request(`/api/users/${registration.payload.user.id}`, { cookie });
  assert.equal(publicProfile.response.status, 200);
  assert.equal(publicProfile.payload.user.id, registration.payload.user.id);
  assert.equal(publicProfile.payload.user.bio, "Sharing small moments.");
  assert.equal("email" in publicProfile.payload.user, false);
  assert.equal(publicProfile.payload.stats.posts, 0);
  const missingProfile = await request("/api/users/not-a-real-user");
  assert.equal(missingProfile.response.status, 404);

  const invalidTheme = await request("/api/auth/settings", {
    method: "PUT",
    cookie,
    body: { theme: "rainbow", liveUpdates: false }
  });
  assert.equal(invalidTheme.response.status, 400);

  const passwordUpdate = await request("/api/auth/password", {
    method: "PUT",
    cookie,
    body: { currentPassword: "A-strong-test-password", newPassword: "A-new-strong-password" }
  });
  assert.equal(passwordUpdate.response.status, 200);
  const oldPasswordRejected = await request("/api/auth/login", {
    method: "POST",
    body: { email: "test@example.com", password: "A-strong-test-password" }
  });
  assert.equal(oldPasswordRejected.response.status, 401);

  const duplicate = await request("/api/auth/register", {
    method: "POST",
    body: { name: "Test User", email: "TEST@example.com", password: "A-strong-test-password" }
  });
  assert.equal(duplicate.response.status, 409);

  const invalidPost = await request("/api/posts", {
    method: "POST",
    cookie,
    body: { text: "   " }
  });
  assert.equal(invalidPost.response.status, 400);

  const created = await request("/api/posts", {
    method: "POST",
    cookie,
    body: { text: "A persistent test post" }
  });
  assert.equal(created.response.status, 201);
  const postId = created.payload.post.id;
  assert.equal(created.payload.post.author.name, "Test Gather User");

  const feed = await request("/api/posts?filter=following", { cookie });
  assert.ok(feed.payload.posts.some(post => post.id === postId));

  const like = await request(`/api/posts/${postId}/like`, { method: "POST", cookie });
  assert.equal(like.payload.liked, true);
  const likedAfterFetch = await request("/api/posts?filter=following", { cookie });
  assert.equal(likedAfterFetch.payload.posts.find(post => post.id === postId).liked, true);
  const unlike = await request(`/api/posts/${postId}/like`, { method: "POST", cookie });
  assert.equal(unlike.payload.liked, false);

  const comment = await request(`/api/posts/${postId}/comments`, {
    method: "POST",
    cookie,
    body: { text: "A saved reply" }
  });
  assert.equal(comment.response.status, 201);
  assert.equal(comment.payload.comment.text, "A saved reply");
  assert.equal(comment.payload.comment.userId, registration.payload.user.id);
  const commentsAfterFetch = await request("/api/posts?filter=following", { cookie });
  assert.ok(commentsAfterFetch.payload.posts.find(post => post.id === postId).comments
    .some(reply => reply.text === "A saved reply"));

  const profileAfterPost = await request("/api/profile", { cookie });
  assert.equal(profileAfterPost.payload.stats.posts, 1);
  assert.ok(profileAfterPost.payload.posts.some(post => post.id === postId));

  const shared = await request(`/api/posts/${postId}/share`, { method: "POST", cookie });
  assert.equal(shared.payload.shared, true);
  const duplicateShare = await request(`/api/posts/${postId}/share`, { method: "POST", cookie });
  assert.equal(duplicateShare.payload.shared, true);
  const sharedPost = await request("/api/posts?filter=following", { cookie });
  assert.equal(sharedPost.payload.posts.find(post => post.id === postId).shared, true);

  const saved = await request(`/api/posts/${postId}/save`, { method: "POST", cookie });
  assert.deepEqual(saved.payload, { saved: true });
  const savedPosts = await request("/api/saved", { cookie });
  assert.equal(savedPosts.payload.posts[0].id, postId);
  assert.equal(savedPosts.payload.posts[0].saved, true);
  const unsaved = await request(`/api/posts/${postId}/save`, { method: "POST", cookie });
  assert.deepEqual(unsaved.payload, { saved: false });
  assert.equal((await request("/api/saved", { cookie })).payload.posts.length, 0);

  db.prepare(`
    INSERT INTO users (id, display_name, email, password_hash, avatar_color)
    VALUES ('community-user', 'Community User', 'community@example.com', 'test-hash', '#7199a6')
  `).run();
  const communities = await request("/api/communities", { cookie });
  assert.equal(communities.response.status, 200);
  assert.ok(communities.payload.communities.some(person => person.id === "community-user"));
  const communityProfile = await request("/api/users/community-user", { cookie });
  assert.equal(communityProfile.response.status, 200);
  assert.equal(communityProfile.payload.user.following, false);
  assert.equal(communityProfile.payload.stats.followers, 0);
  const follow = await request("/api/users/community-user/follow", { method: "POST", cookie });
  assert.deepEqual(follow.payload, { following: true });
  const followedProfile = await request("/api/users/community-user", { cookie });
  assert.equal(followedProfile.payload.user.following, true);
  assert.equal(followedProfile.payload.stats.followers, 1);
  assert.ok((await request("/api/communities", { cookie })).payload.communities
    .find(person => person.id === "community-user").following);
  const unfollow = await request("/api/users/community-user/follow", { method: "POST", cookie });
  assert.deepEqual(unfollow.payload, { following: false });

  const story = await request("/api/stories", {
    method: "POST",
    cookie,
    body: { text: "A test story" }
  });
  assert.equal(story.response.status, 201);
  assert.ok(Date.parse(story.payload.story.expiresAt) > Date.now());
  const stories = await request("/api/stories");
  assert.ok(stories.payload.stories.some(item => item.id === story.payload.story.id));

  const badOrigin = await request("/api/posts", {
    method: "POST",
    cookie,
    origin: "https://attacker.example",
    body: { text: "Should not be accepted" }
  });
  assert.equal(badOrigin.response.status, 403);

  const logout = await request("/api/auth/logout", { method: "POST", cookie });
  assert.equal(logout.response.status, 204);
  const loggedOut = await request("/api/auth/me", { cookie });
  assert.equal(loggedOut.payload.user, null);

  const login = await request("/api/auth/login", {
    method: "POST",
    body: { email: "TEST@example.com", password: "A-new-strong-password" }
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.payload.user.id, registration.payload.user.id);

  const invalidJson = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{invalid"
  });
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.code, "INVALID_JSON");

  const readStatuses = await Promise.all(
    Array.from({ length: 35 }, () => request("/api/posts").then(result => result.response.status))
  );
  assert.ok(readStatuses.every(status => status === 200));
});

test("development demo seed and frontend are available", async () => {
  const demoDatabase = openDatabase(":memory:", { seed: true });
  try {
    assert.equal(demoDatabase.prepare("SELECT COUNT(*) AS count FROM users").get().count, 8);
    assert.equal(demoDatabase.prepare("SELECT COUNT(*) AS count FROM posts").get().count, 5);
    assert.equal(demoDatabase.prepare("SELECT COUNT(*) AS count FROM stories").get().count, 7);
  } finally {
    demoDatabase.close();
  }

  const page = await fetch(baseUrl);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Gather — Live Social Feed/);
  assert.match(page.headers.get("content-security-policy"), /img-src[^;]*blob:/);
  const javascript = await fetch(`${baseUrl}/js/app.js`);
  assert.equal(javascript.status, 200);
  assert.match(javascript.headers.get("content-type"), /javascript/);
  const stylesheet = await fetch(`${baseUrl}/css/styles.css`);
  assert.equal(stylesheet.status, 200);
  const css = await stylesheet.text();
  assert.match(css, /post-media/);
  assert.match(css, /community-card/);
  assert.match(css, /\[hidden\]/);
  assert.match(html, /data-view="discover"/);
  assert.match(html, /data-view="saved"/);
});

test("Blob media references reject unsupported and external uploads", async () => {
  await assert.rejects(
    validateBlobMedia({ url: "https://example.com/image.png", type: "image/png" }),
    error => error.status === 400 && error.code === "INVALID_MEDIA"
  );
  await assert.rejects(
    validateBlobMedia({ url: "https://gather.public.blob.vercel-storage.com/image.png", type: "text/html" }),
    error => error.status === 400 && error.code === "INVALID_MEDIA"
  );
});

test("existing SQLite databases receive media columns without data loss", () => {
  const filename = path.join(temporaryDirectory, "legacy.sqlite");
  const legacyDb = new Database(filename);
  legacyDb.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE posts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 280),
      art TEXT,
      caption TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE stories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 180),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);
  legacyDb.prepare(`
    INSERT INTO users (id, display_name, email, password_hash, avatar_color, created_at)
    VALUES ('legacy-user', 'Legacy User', 'legacy@example.com', 'legacy-hash', '#8f78d6', '2025-01-01T00:00:00Z')
  `).run();
  legacyDb.close();

  const migrated = openDatabase(filename);
  try {
    const postColumns = migrated.pragma("table_info(posts)").map(column => column.name);
    const storyColumns = migrated.pragma("table_info(stories)").map(column => column.name);
    const userColumns = migrated.pragma("table_info(users)").map(column => column.name);
    assert.ok(postColumns.includes("media_url"));
    assert.ok(postColumns.includes("media_type"));
    assert.ok(storyColumns.includes("media_url"));
    assert.ok(storyColumns.includes("media_type"));
    assert.ok(userColumns.includes("bio"));
    assert.ok(userColumns.includes("avatar_url"));
    assert.ok(userColumns.includes("theme"));
    assert.ok(userColumns.includes("live_updates"));
    const legacyUser = migrated.prepare("SELECT display_name, bio, avatar_url, theme, live_updates FROM users WHERE id = ?")
      .get("legacy-user");
    assert.equal(legacyUser.display_name, "Legacy User");
    assert.equal(legacyUser.bio, "");
    assert.equal(legacyUser.avatar_url, null);
    assert.equal(legacyUser.theme, "system");
    assert.equal(legacyUser.live_updates, 1);
  } finally {
    migrated.close();
  }
});

test("SQLite data remains available after reopening the database", () => {
  const filename = path.join(temporaryDirectory, "persistent.sqlite");
  let persistentDb = openDatabase(filename);
  persistentDb.prepare(`
    INSERT INTO users (id, display_name, email, password_hash, avatar_color)
    VALUES ('persist-user', 'Persist User', 'persist@example.com', 'test-hash', '#8f78d6')
  `).run();
  persistentDb.prepare("INSERT INTO posts (id, user_id, body) VALUES ('persist-post', 'persist-user', 'Still here')")
    .run();
  persistentDb.close();

  persistentDb = openDatabase(filename);
  try {
    assert.equal(
      persistentDb.prepare("SELECT body FROM posts WHERE id = 'persist-post'").get().body,
      "Still here"
    );
  } finally {
    persistentDb.close();
  }
});

test("authenticated posts and stories accept validated image uploads", async () => {
  const login = await request("/api/auth/login", {
    method: "POST",
    body: { email: "test@example.com", password: "A-new-strong-password" }
  });
  assert.equal(login.response.status, 200);

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rXcAAAAASUVORK5CYII=",
    "base64"
  );
  const avatarBody = new FormData();
  avatarBody.set("avatar", new Blob([png], { type: "image/png" }), "profile.png");
  const avatar = await request("/api/auth/profile/avatar", {
    method: "PUT",
    cookie: login.setCookie,
    body: avatarBody
  });
  assert.equal(avatar.response.status, 200);
  assert.match(avatar.payload.user.avatarUrl, /^\/uploads\/[a-f0-9-]+\.png$/);

  const ownProfile = await request("/api/profile", { cookie: login.setCookie });
  assert.equal(ownProfile.payload.user.avatarUrl, avatar.payload.user.avatarUrl);
  const publicProfile = await request(`/api/users/${encodeURIComponent(avatar.payload.user.id)}`);
  assert.equal(publicProfile.payload.user.avatarUrl, avatar.payload.user.avatarUrl);

  const postBody = new FormData();
  postBody.set("text", "Photo from my camera roll");
  postBody.set("media", new Blob([png], { type: "image/png" }), "camera.png");
  const post = await request("/api/posts", {
    method: "POST",
    cookie: login.setCookie,
    body: postBody
  });
  assert.equal(post.response.status, 201);
  assert.equal(post.payload.post.text, "Photo from my camera roll");
  assert.equal(post.payload.post.mediaType, "image/png");
  assert.match(post.payload.post.mediaUrl, /^\/uploads\/[a-f0-9-]+\.png$/);
  assert.equal(post.payload.post.author.avatarUrl, avatar.payload.user.avatarUrl);
  const comment = await request(`/api/posts/${encodeURIComponent(post.payload.post.id)}/comments`, {
    method: "POST",
    cookie: login.setCookie,
    body: { text: "Looking good!" }
  });
  assert.equal(comment.response.status, 201);
  assert.equal(comment.payload.comment.avatarUrl, avatar.payload.user.avatarUrl);

  const mediaResponse = await fetch(`${baseUrl}${post.payload.post.mediaUrl}`);
  assert.equal(mediaResponse.status, 200);
  assert.match(mediaResponse.headers.get("content-type"), /image\/png/);
  assert.equal(mediaResponse.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await mediaResponse.arrayBuffer()), png);

  const storyBody = new FormData();
  storyBody.set("media", new Blob([png], { type: "image/png" }), "story.png");
  const story = await request("/api/stories", {
    method: "POST",
    cookie: login.setCookie,
    body: storyBody
  });
  assert.equal(story.response.status, 201);
  assert.equal(story.payload.story.mediaType, "image/png");
  assert.equal(story.payload.story.user.avatarUrl, avatar.payload.user.avatarUrl);
  const stories = await request("/api/stories");
  assert.ok(stories.payload.stories.some(item => item.id === story.payload.story.id
    && item.mediaUrl === story.payload.story.mediaUrl
    && item.user.avatarUrl === avatar.payload.user.avatarUrl));

  const invalidBody = new FormData();
  invalidBody.set("text", "Spoofed image");
  invalidBody.set("media", new Blob(["not an image"], { type: "image/png" }), "spoof.png");
  const invalid = await request("/api/posts", {
    method: "POST",
    cookie: login.setCookie,
    body: invalidBody
  });
  assert.equal(invalid.response.status, 415);
  assert.equal(invalid.payload.error.code, "INVALID_MEDIA");

  const unsupportedBody = new FormData();
  unsupportedBody.set("media", new Blob(["document"], { type: "text/plain" }), "notes.txt");
  const unsupported = await request("/api/stories", {
    method: "POST",
    cookie: login.setCookie,
    body: unsupportedBody
  });
  assert.equal(unsupported.response.status, 415);

  const unsupportedAvatarBody = new FormData();
  unsupportedAvatarBody.set("avatar", new Blob(["document"], { type: "text/plain" }), "notes.txt");
  const unsupportedAvatar = await request("/api/auth/profile/avatar", {
    method: "PUT",
    cookie: login.setCookie,
    body: unsupportedAvatarBody
  });
  assert.equal(unsupportedAvatar.response.status, 415);

  const invalidAvatarBody = new FormData();
  invalidAvatarBody.set("avatar", new Blob(["not an image"], { type: "image/png" }), "spoof.png");
  const invalidAvatar = await request("/api/auth/profile/avatar", {
    method: "PUT",
    cookie: login.setCookie,
    body: invalidAvatarBody
  });
  assert.equal(invalidAvatar.response.status, 415);
  assert.equal(invalidAvatar.payload.error.code, "INVALID_MEDIA");

  const oversizedAvatarBody = new FormData();
  oversizedAvatarBody.set("avatar", new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: "image/png" }), "large.png");
  const oversizedAvatar = await request("/api/auth/profile/avatar", {
    method: "PUT",
    cookie: login.setCookie,
    body: oversizedAvatarBody
  });
  assert.equal(oversizedAvatar.response.status, 413);
  assert.match(oversizedAvatar.payload.error.message, /5 MB/);
});

test("production sessions use secure cookies and production headers", async () => {
  const productionServer = createApp({
    db,
    events: createEventHub(),
    production: true,
    mediaDirectory: path.join(temporaryDirectory, "uploads")
  }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    productionServer.once("listening", resolve);
    productionServer.once("error", reject);
  });

  try {
    const config = await fetch(`http://127.0.0.1:${productionServer.address().port}/api/config`);
    assert.deepEqual(await config.json(), { demoAccountAvailable: false, blobUploadsEnabled: false });
    const response = await fetch(`http://127.0.0.1:${productionServer.address().port}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "test@example.com", password: "A-new-strong-password" })
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.getSetCookie()[0], /Secure/i);
    assert.match(response.headers.get("content-security-policy"), /script-src 'self'/);
  } finally {
    await new Promise((resolve, reject) => {
      productionServer.close(error => error ? reject(error) : resolve());
    });
  }
});

test("PostgreSQL storage supports registration, feed search, and likes", async () => {
  const engine = new PGlite();
  const query = async (sql, parameters = []) => {
    if (sql.includes(";")) {
      await engine.exec(sql);
      return { rows: [], rowCount: 0 };
    }
    const result = await engine.query(sql, parameters);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = {
    query,
    async connect() {
      return { query, release() {} };
    },
    end() {
      return engine.close();
    }
  };
  const postgresDb = createPostgresDatabase(pool);
  const postgresServer = createApp({
    db: postgresDb,
    events: createEventHub(),
    serveStatic: false
  }).listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    postgresServer.once("listening", resolve);
    postgresServer.once("error", reject);
  });

  const endpoint = `http://127.0.0.1:${postgresServer.address().port}`;
  const send = async (route, { method = "GET", body, cookie } = {}) => {
    const response = await fetch(`${endpoint}${route}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return {
      response,
      payload: response.status === 204 ? null : await response.json(),
      cookie: response.headers.getSetCookie?.()[0]?.split(";")[0] ?? null
    };
  };

  try {
    const registration = await send("/api/auth/register", {
      method: "POST",
      body: { name: "Neon User", email: "neon@example.com", password: "A-strong-test-password" }
    });
    assert.equal(registration.response.status, 201);

    const created = await send("/api/posts", {
      method: "POST",
      cookie: registration.cookie,
      body: { text: "Postgres keeps this moment" }
    });
    assert.equal(created.response.status, 201);

    const search = await send("/api/posts?search=keeps");
    assert.equal(search.response.status, 200);
    assert.equal(search.payload.posts[0].id, created.payload.post.id);

    const liked = await send(`/api/posts/${created.payload.post.id}/like`, {
      method: "POST",
      cookie: registration.cookie
    });
    assert.deepEqual(liked.payload, { liked: true, likes: 1 });
  } finally {
    await new Promise((resolve, reject) => {
      postgresServer.close(error => error ? reject(error) : resolve());
    });
    await postgresDb.close();
  }
});
