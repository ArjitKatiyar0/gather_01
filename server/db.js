import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import pg from "pg";

const demoPassword = "GatherDemo2026!";
const demoUsers = [
  ["demo", "Arjit Katiyar", "demo@gather.local", "#8f78d6"],
  ["maya", "Maya Chen", "maya@gather.local", "#d79182"],
  ["jordan", "Jordan Lee", "jordan@gather.local", "#7199a6"],
  ["sam", "Sam Patel", "sam@gather.local", "#c49b62"],
  ["nina", "Nina Flores", "nina@gather.local", "#7d9a77"],
  ["theo", "Theo Brooks", "theo@gather.local", "#a786bd"],
  ["ava", "Ava Morgan", "ava@gather.local", "#d27d8b"],
  ["riley", "Riley Park", "riley@gather.local", "#668da9"]
];

const demoPosts = [
  ["maya", "Took the long way home and found this little pocket of quiet. Exactly what I needed today. 🌿", "garden", "A little room to breathe", 24],
  ["theo", "The sky put on a whole show tonight and I almost missed it because I was looking at my phone. 🌅", "sunrise", "The sky said, look up", 38],
  ["jordan", "A new ritual: coffee, a good playlist, and absolutely nowhere to be for the next hour. ☕", "coffee", "The art of taking it slow", 17],
  ["nina", "Wandered around the city with no plan. Came back with a camera roll full of tiny happy things. 📷", "city", "Somewhere along the way", 52],
  ["ava", "Small win: finally planted the herbs I’ve been talking about for months. 🌱", null, null, 12]
];

const demoStories = [
  ["maya", "Taking the scenic route today 🌿"],
  ["jordan", "Found my new favorite little coffee spot ☕"],
  ["sam", "Sunday market haul, feeling inspired 🍊"],
  ["nina", "Fresh air fixes almost everything 🌱"],
  ["theo", "A good day to start something new ✨"],
  ["ava", "Golden hour never disappoints 🌅"],
  ["riley", "Out here collecting little moments 📷"]
];

export function openDatabase(filename, { seed = false } = {}) {
  if (process.env.DATABASE_URL) {
    return openPostgresDatabase(process.env.DATABASE_URL, { seed });
  }
  return openSqliteDatabase(filename, { seed });
}

function openSqliteDatabase(filename, { seed = false } = {}) {
  const resolvedPath = filename === ":memory:" ? filename : path.resolve(filename);
  if (resolvedPath !== ":memory:") {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  const db = new Database(resolvedPath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      avatar_url TEXT,
      bio TEXT NOT NULL DEFAULT '',
      theme TEXT NOT NULL DEFAULT 'system',
      live_updates INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 280),
      art TEXT,
      caption TEXT,
      media_url TEXT,
      media_type TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS posts_created ON posts(created_at DESC);
    CREATE TABLE IF NOT EXISTS follows (
      follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      followed_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      PRIMARY KEY (follower_id, followed_id),
      CHECK (follower_id != followed_id)
    );
    CREATE TABLE IF NOT EXISTS likes (
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      PRIMARY KEY (post_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 180),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS comments_post_created ON comments(post_id, created_at);
    CREATE TABLE IF NOT EXISTS shares (
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      PRIMARY KEY (post_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS bookmarks (
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      PRIMARY KEY (post_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS bookmarks_user_created ON bookmarks(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS stories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 180),
      media_url TEXT,
      media_type TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS stories_expiry ON stories(expires_at);
  `);
  addColumnIfMissing(db, "posts", "media_url", "TEXT");
  addColumnIfMissing(db, "posts", "media_type", "TEXT");
  addColumnIfMissing(db, "stories", "media_url", "TEXT");
  addColumnIfMissing(db, "stories", "media_type", "TEXT");
  addColumnIfMissing(db, "users", "bio", "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(db, "users", "avatar_url", "TEXT");
  addColumnIfMissing(db, "users", "theme", "TEXT NOT NULL DEFAULT 'system'");
  addColumnIfMissing(db, "users", "live_updates", "INTEGER NOT NULL DEFAULT 1");

  if (seed) seedDatabase(db);
  return db;
}

const postgresSchema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    avatar_color TEXT NOT NULL,
    avatar_url TEXT,
    bio TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'system',
    live_updates BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 280),
    art TEXT,
    caption TEXT,
    media_url TEXT,
    media_type TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS posts_created ON posts(created_at DESC);
  CREATE TABLE IF NOT EXISTS follows (
    follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followed_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (follower_id, followed_id),
    CHECK (follower_id != followed_id)
  );
  CREATE TABLE IF NOT EXISTS likes (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 180),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS comments_post_created ON comments(post_id, created_at);
  CREATE TABLE IF NOT EXISTS shares (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS bookmarks (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS bookmarks_user_created ON bookmarks(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 180),
    media_url TEXT,
    media_type TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS stories_expiry ON stories(expires_at);
`;

function openPostgresDatabase(connectionString, { seed = false } = {}) {
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000
  });
  return createPostgresDatabase(pool, { seed });
}

export function createPostgresDatabase(pool, { seed = false } = {}) {
  const db = {
    isPostgres: true,
    ready: pool.query(postgresSchema).then(() => seed ? seedPostgresDatabase(pool) : undefined),
    prepare(sql) {
      let placeholderIndex = 0;
      const postgresSql = sql.replace(/\?/g, () => `$${++placeholderIndex}`);
      return {
        async get(...parameters) {
          await db.ready;
          const result = await pool.query(postgresSql, parameters);
          return result.rows[0];
        },
        async all(...parameters) {
          await db.ready;
          const result = await pool.query(postgresSql, parameters);
          return result.rows;
        },
        async run(...parameters) {
          await db.ready;
          const result = await pool.query(postgresSql, parameters);
          return { changes: result.rowCount ?? result.rows.length };
        }
      };
    },
    async toggleLike(postId, userId) {
      await db.ready;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query(
          "SELECT 1 FROM likes WHERE post_id = $1 AND user_id = $2",
          [postId, userId]
        );
        if (existing.rows.length) {
          await client.query("DELETE FROM likes WHERE post_id = $1 AND user_id = $2", [postId, userId]);
        } else {
          await client.query(
            "INSERT INTO likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            [postId, userId]
          );
        }
        await client.query("COMMIT");
        return !existing.rows.length;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close() {
      return pool.end();
    }
  };
  return db;
}

async function seedPostgresDatabase(pool) {
  const { rows } = await pool.query("SELECT 1 FROM users LIMIT 1");
  if (rows.length) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hash = await bcrypt.hash(demoPassword, 10);
    for (const [id, name, email, color] of demoUsers) {
      await client.query(
        "INSERT INTO users (id, display_name, email, password_hash, avatar_color) VALUES ($1, $2, $3, $4, $5)",
        [id, name, email, hash, color]
      );
    }
    for (const id of ["maya", "jordan", "sam", "nina"]) {
      await client.query("INSERT INTO follows (follower_id, followed_id) VALUES ('demo', $1)", [id]);
    }
    const now = Date.now();
    for (const [index, [userId, body, art, caption, likes]] of demoPosts.entries()) {
      const postId = `seed-post-${index + 1}`;
      const createdAt = new Date(now - (index + 1) * 4 * 60_000).toISOString();
      await client.query(
        "INSERT INTO posts (id, user_id, body, art, caption, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [postId, userId, body, art, caption, createdAt]
      );
      for (let likeIndex = 0; likeIndex < likes; likeIndex += 1) {
        const liker = demoUsers[(likeIndex + index + 1) % demoUsers.length][0];
        if (liker !== userId) {
          await client.query(
            "INSERT INTO likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            [postId, liker]
          );
        }
      }
    }
    const commentSeeds = [
      ["seed-comment-1", "seed-post-1", "jordan", "This is so lovely.", now - 90_000],
      ["seed-comment-2", "seed-post-3", "maya", "That sounds perfect.", now - 10 * 60_000],
      ["seed-comment-3", "seed-post-3", "sam", "Adding this to my Sunday plan ☕", now - 9 * 60_000]
    ];
    for (const [id, postId, userId, body, createdAt] of commentSeeds) {
      await client.query(
        "INSERT INTO comments (id, post_id, user_id, body, created_at) VALUES ($1, $2, $3, $4, $5)",
        [id, postId, userId, body, new Date(createdAt).toISOString()]
      );
    }
    for (const [index, [userId, body]] of demoStories.entries()) {
      await client.query(
        "INSERT INTO stories (id, user_id, body, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)",
        [
          `seed-story-${index + 1}`,
          userId,
          body,
          new Date(now - index * 12 * 60_000).toISOString(),
          new Date(now + 24 * 60 * 60_000).toISOString()
        ]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function addColumnIfMissing(db, table, column, type) {
  const columns = db.pragma(`table_info(${table})`);
  if (!columns.some(item => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

function seedDatabase(db) {
  if (db.prepare("SELECT 1 FROM users LIMIT 1").get()) return;

  const hash = bcrypt.hashSync(demoPassword, 10);
  const createUser = db.prepare(
    "INSERT INTO users (id, display_name, email, password_hash, avatar_color) VALUES (?, ?, ?, ?, ?)"
  );
  const now = Date.now();
  const transaction = db.transaction(() => {
    for (const [id, name, email, color] of demoUsers) {
      createUser.run(id, name, email, hash, color);
    }

    const createFollow = db.prepare("INSERT INTO follows (follower_id, followed_id) VALUES (?, ?)");
    for (const id of ["maya", "jordan", "sam", "nina"]) createFollow.run("demo", id);

    const createPost = db.prepare(
      "INSERT INTO posts (id, user_id, body, art, caption, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    demoPosts.forEach(([userId, body, art, caption, likes], index) => {
      const postId = `seed-post-${index + 1}`;
      const createdAt = new Date(now - (index + 1) * 4 * 60_000).toISOString();
      createPost.run(postId, userId, body, art, caption, createdAt);
      for (let likeIndex = 0; likeIndex < likes; likeIndex += 1) {
        const liker = demoUsers[(likeIndex + index + 1) % demoUsers.length][0];
        if (liker !== userId) {
          db.prepare("INSERT OR IGNORE INTO likes (post_id, user_id) VALUES (?, ?)").run(postId, liker);
        }
      }
    });

    const createComment = db.prepare("INSERT INTO comments (id, post_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)");
    createComment.run("seed-comment-1", "seed-post-1", "jordan", "This is so lovely.", new Date(now - 90_000).toISOString());
    createComment.run("seed-comment-2", "seed-post-3", "maya", "That sounds perfect.", new Date(now - 10 * 60_000).toISOString());
    createComment.run("seed-comment-3", "seed-post-3", "sam", "Adding this to my Sunday plan ☕", new Date(now - 9 * 60_000).toISOString());

    const createStory = db.prepare(
      "INSERT INTO stories (id, user_id, body, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
    );
    demoStories.forEach(([userId, body], index) => {
      createStory.run(
        `seed-story-${index + 1}`,
        userId,
        body,
        new Date(now - index * 12 * 60_000).toISOString(),
        new Date(now + 24 * 60 * 60_000).toISOString()
      );
    });
  });

  transaction();
}

export const demoAccount = Object.freeze({
  email: "demo@gather.local",
  password: demoPassword
});
