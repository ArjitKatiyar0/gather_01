import { randomUUID } from "node:crypto";
import { Router } from "express";
import { requireAuth } from "../auth-middleware.js";
import { HttpError } from "../errors.js";
import { createMediaUpload, deleteMedia, persistMedia, validateBlobMedia } from "../media.js";
import { publicUser } from "./auth.js";

const MAX_POSTS = 40;
const POST_BODY_LIMIT = 280;
const COMMENT_BODY_LIMIT = 180;
const STORY_BODY_LIMIT = 180;

function normalizeText(value, limit, fieldName) {
  if (typeof value !== "string") {
    throw new HttpError(400, "INVALID_INPUT", `${fieldName} must be text.`);
  }
  const text = value.trim();
  if (!text || text.length > limit) {
    throw new HttpError(400, "INVALID_INPUT", `${fieldName} must be between 1 and ${limit} characters.`);
  }
  return text;
}

async function getPost(db, postId, viewerId) {
  const post = await db.prepare(`
    SELECT
      posts.id, posts.body, posts.art, posts.caption, posts.media_url, posts.media_type, posts.created_at,
      users.id AS author_id, users.display_name, users.email, users.avatar_color, users.avatar_url,
      (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id) AS like_count,
      (SELECT COUNT(*) FROM comments WHERE comments.post_id = posts.id) AS comment_count,
      (SELECT COUNT(*) FROM shares WHERE shares.post_id = posts.id) AS share_count,
      EXISTS (SELECT 1 FROM likes WHERE likes.post_id = posts.id AND likes.user_id = ?) AS liked,
      EXISTS (SELECT 1 FROM shares WHERE shares.post_id = posts.id AND shares.user_id = ?) AS shared,
      EXISTS (SELECT 1 FROM bookmarks WHERE bookmarks.post_id = posts.id AND bookmarks.user_id = ?) AS saved,
      EXISTS (SELECT 1 FROM follows WHERE follows.follower_id = ? AND follows.followed_id = posts.user_id) AS following
    FROM posts
    JOIN users ON users.id = posts.user_id
    WHERE posts.id = ?
  `).get(viewerId ?? "", viewerId ?? "", viewerId ?? "", viewerId ?? "", postId);
  if (!post) return null;

  const comments = (await db.prepare(`
    SELECT comments.id, comments.body, comments.created_at, users.id AS user_id,
      users.display_name, users.avatar_color, users.avatar_url
    FROM comments
    JOIN users ON users.id = comments.user_id
    WHERE comments.post_id = ?
    ORDER BY comments.created_at ASC
    LIMIT 50
  `).all(postId)).map(comment => ({
    id: comment.id,
    userId: comment.user_id,
    name: comment.display_name,
    color: comment.avatar_color,
    avatarUrl: comment.avatar_url,
    text: comment.body,
    createdAt: comment.created_at
  }));

  return {
    id: post.id,
    author: {
      id: post.author_id,
      name: post.display_name,
      color: post.avatar_color,
      avatarUrl: post.avatar_url,
      initials: post.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()
    },
    text: post.body,
    art: post.art,
    caption: post.caption,
    mediaUrl: post.media_url,
    mediaType: post.media_type,
    createdAt: post.created_at,
    likes: Number(post.like_count),
    liked: Boolean(post.liked),
    comments,
    following: Boolean(post.following),
    shared: Boolean(post.shared),
    saved: Boolean(post.saved),
    shares: Number(post.share_count)
  };
}

export function createFeedRouter(db, events) {
  const router = Router();
  const upload = createMediaUpload();

  router.get("/users/:userId", async (request, response, next) => {
    const user = await db.prepare(`
      SELECT id, display_name, avatar_color, avatar_url, bio
      FROM users
      WHERE id = ?
    `).get(request.params.userId);
    if (!user) {
      next(new HttpError(404, "USER_NOT_FOUND", "That person could not be found."));
      return;
    }

    const viewerId = request.user?.id ?? "";
    const stats = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM posts WHERE user_id = ?) AS posts,
        (SELECT COUNT(*) FROM follows WHERE followed_id = ?) AS followers,
        (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following,
        EXISTS (
          SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = ?
        ) AS is_following
    `).get(user.id, user.id, user.id, viewerId, user.id);
    const posts = await db.prepare("SELECT id FROM posts WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(user.id, MAX_POSTS);
    response.json({
      user: {
        id: user.id,
        name: user.display_name,
        color: user.avatar_color,
        avatarUrl: user.avatar_url ?? null,
        bio: user.bio ?? "",
        initials: user.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase(),
        following: Boolean(stats.is_following)
      },
      stats: {
        posts: Number(stats.posts),
        followers: Number(stats.followers),
        following: Number(stats.following)
      },
      posts: await Promise.all(posts.map(post => getPost(db, post.id, viewerId)))
    });
  });

  router.get("/communities", requireAuth, async (request, response) => {
    const communities = (await db.prepare(`
      SELECT users.id, users.display_name, users.avatar_color, users.avatar_url,
        EXISTS (
          SELECT 1 FROM follows
          WHERE follows.follower_id = ? AND follows.followed_id = users.id
        ) AS following,
        (SELECT COUNT(*) FROM follows WHERE follows.followed_id = users.id) AS follower_count
      FROM users
      WHERE       users.id != ?
      ORDER BY following DESC, lower(users.display_name)
    `).all(request.user.id, request.user.id)).map(user => ({
      id: user.id,
      name: user.display_name,
      color: user.avatar_color,
      avatarUrl: user.avatar_url,
      initials: user.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase(),
      following: Boolean(user.following),
      followers: Number(user.follower_count)
    }));
    response.json({ communities });
  });

  router.get("/saved", requireAuth, async (request, response) => {
    const rows = await db.prepare(`
      SELECT posts.id
      FROM bookmarks
      JOIN posts ON posts.id = bookmarks.post_id
      WHERE bookmarks.user_id = ?
      ORDER BY bookmarks.created_at DESC
      LIMIT ?
    `).all(request.user.id, MAX_POSTS);
    response.json({ posts: await Promise.all(rows.map(row => getPost(db, row.id, request.user.id))) });
  });

  router.get("/profile", requireAuth, async (request, response) => {
    const userId = request.user.id;
    const stats = await db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM posts WHERE user_id = ?) AS posts,
        (SELECT COUNT(*) FROM follows WHERE followed_id = ?) AS followers,
        (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following
    `).get(userId, userId, userId);
    const rows = await db.prepare("SELECT id FROM posts WHERE user_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(userId, MAX_POSTS);
    response.json({
      user: {
        id: request.user.id,
        name: request.user.display_name,
        email: request.user.email,
        color: request.user.avatar_color,
        avatarUrl: request.user.avatar_url ?? null,
        bio: request.user.bio ?? "",
        theme: request.user.theme ?? "system",
        liveUpdates: Boolean(request.user.live_updates ?? 1),
        initials: request.user.display_name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase()
      },
      stats: {
        posts: Number(stats.posts),
        followers: Number(stats.followers),
        following: Number(stats.following)
      },
      posts: await Promise.all(rows.map(row => getPost(db, row.id, userId)))
    });
  });

  router.post("/users/:userId/follow", requireAuth, async (request, response, next) => {
    if (request.params.userId === request.user.id) {
      next(new HttpError(400, "INVALID_INPUT", "You cannot follow yourself."));
      return;
    }
    if (!await db.prepare("SELECT 1 FROM users WHERE id = ?").get(request.params.userId)) {
      next(new HttpError(404, "USER_NOT_FOUND", "That person could not be found."));
      return;
    }
    const existing = await db.prepare(
      "SELECT 1 FROM follows WHERE follower_id = ? AND followed_id = ?"
    ).get(request.user.id, request.params.userId);
    if (existing) {
      await db.prepare("DELETE FROM follows WHERE follower_id = ? AND followed_id = ?")
        .run(request.user.id, request.params.userId);
    } else {
      await db.prepare("INSERT INTO follows (follower_id, followed_id) VALUES (?, ?)")
        .run(request.user.id, request.params.userId);
    }
    response.json({ following: !existing });
  });

  router.get("/posts", async (request, response, next) => {
    const filter = request.query.filter === "following" ? "following" : "for-you";
    if (filter === "following" && !request.user) {
      next(new HttpError(401, "AUTH_REQUIRED", "Sign in to see posts from your circle."));
      return;
    }

    const search = typeof request.query.search === "string"
      ? request.query.search.trim().slice(0, 80).toLocaleLowerCase()
      : "";
    const searchPattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await db.prepare(`
      SELECT posts.id
      FROM posts
      JOIN users ON users.id = posts.user_id
      WHERE (? = '' OR lower(users.display_name || ' ' || posts.body) LIKE ? ESCAPE '\\')
        AND (? != 'following' OR posts.user_id = ?
          OR EXISTS (
            SELECT 1 FROM follows
            WHERE follows.follower_id = ? AND follows.followed_id = posts.user_id
          ))
      ORDER BY posts.created_at DESC
      LIMIT ?
    `).all(search, searchPattern, filter, request.user?.id ?? "", request.user?.id ?? "", MAX_POSTS);
    response.json({ posts: await Promise.all(rows.map(row => getPost(db, row.id, request.user?.id))) });
  });

  router.post("/posts", requireAuth, upload.single("media"), async (request, response) => {
    const text = typeof request.body.text === "string" ? request.body.text.trim() : "";
    if (text.length > POST_BODY_LIMIT) {
      throw new HttpError(400, "INVALID_INPUT", `Post must be between 1 and ${POST_BODY_LIMIT} characters.`);
    }
    if (!text && !request.file) {
      throw new HttpError(400, "INVALID_INPUT", "Write a post or attach a photo or video.");
    }

    const media = request.file
      ? await persistMedia(request.file, request.app.locals.mediaDirectory)
      : request.body.media
        ? await validateBlobMedia(request.body.media)
        : null;
    const id = randomUUID();
    try {
      await db.prepare(`
        INSERT INTO posts (id, user_id, body, media_url, media_type)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        id,
        request.user.id,
        text || (media.type.startsWith("video/") ? "Shared a video." : "Shared a photo."),
        media?.url ?? null,
        media?.type ?? null
      );
    } catch (error) {
      if (media) await deleteMedia(media);
      throw error;
    }
    const post = await getPost(db, id, request.user.id);
    events.publish("post.created", { id });
    response.status(201).json({ post });
  });

  router.post("/posts/:postId/like", async (request, response, next) => {
    if (!request.user) {
      next(new HttpError(401, "AUTH_REQUIRED", "Sign in to appreciate a post."));
      return;
    }
    const exists = await db.prepare("SELECT 1 FROM posts WHERE id = ?").get(request.params.postId);
    if (!exists) {
      next(new HttpError(404, "POST_NOT_FOUND", "That post could not be found."));
      return;
    }

    const liked = db.isPostgres
      ? await db.toggleLike(request.params.postId, request.user.id)
      : db.transaction(() => {
        const like = db.prepare("SELECT 1 FROM likes WHERE post_id = ? AND user_id = ?");
        const removeLike = db.prepare("DELETE FROM likes WHERE post_id = ? AND user_id = ?");
        const addLike = db.prepare("INSERT INTO likes (post_id, user_id) VALUES (?, ?)");
        if (like.get(request.params.postId, request.user.id)) {
          removeLike.run(request.params.postId, request.user.id);
          return false;
        }
        addLike.run(request.params.postId, request.user.id);
        return true;
      })();

    const post = await getPost(db, request.params.postId, request.user.id);
    events.publish("post.updated", { id: post.id, action: "like" });
    response.json({ liked, likes: post.likes });
  });

  router.post("/posts/:postId/comments", async (request, response, next) => {
    if (!request.user) {
      next(new HttpError(401, "AUTH_REQUIRED", "Sign in to reply to a post."));
      return;
    }
    const body = normalizeText(request.body.text, COMMENT_BODY_LIMIT, "Reply");
    if (!await db.prepare("SELECT 1 FROM posts WHERE id = ?").get(request.params.postId)) {
      next(new HttpError(404, "POST_NOT_FOUND", "That post could not be found."));
      return;
    }

    const id = randomUUID();
    await db.prepare("INSERT INTO comments (id, post_id, user_id, body) VALUES (?, ?, ?, ?)")
      .run(id, request.params.postId, request.user.id, body);
    const post = await getPost(db, request.params.postId, request.user.id);
    const comment = post.comments.find(item => item.id === id);
    events.publish("post.updated", { id: post.id, action: "comment" });
    response.status(201).json({ comment, commentCount: post.comments.length });
  });

  router.post("/posts/:postId/share", async (request, response, next) => {
    if (!request.user) {
      next(new HttpError(401, "AUTH_REQUIRED", "Sign in to share a post."));
      return;
    }
    if (!await db.prepare("SELECT 1 FROM posts WHERE id = ?").get(request.params.postId)) {
      next(new HttpError(404, "POST_NOT_FOUND", "That post could not be found."));
      return;
    }
    await db.prepare("INSERT INTO shares (post_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(request.params.postId, request.user.id);
    events.publish("post.updated", { id: request.params.postId, action: "share" });
    response.json({ shared: true });
  });

  router.post("/posts/:postId/save", async (request, response, next) => {
    if (!request.user) {
      next(new HttpError(401, "AUTH_REQUIRED", "Sign in to save a post."));
      return;
    }
    if (!await db.prepare("SELECT 1 FROM posts WHERE id = ?").get(request.params.postId)) {
      next(new HttpError(404, "POST_NOT_FOUND", "That post could not be found."));
      return;
    }
    const existing = await db.prepare(
      "SELECT 1 FROM bookmarks WHERE post_id = ? AND user_id = ?"
    ).get(request.params.postId, request.user.id);
    if (existing) {
      await db.prepare("DELETE FROM bookmarks WHERE post_id = ? AND user_id = ?")
        .run(request.params.postId, request.user.id);
    } else {
      await db.prepare("INSERT INTO bookmarks (post_id, user_id) VALUES (?, ?)")
        .run(request.params.postId, request.user.id);
    }
    response.json({ saved: !existing });
  });

  router.get("/stories", async (request, response) => {
    const stories = (await db.prepare(`
      SELECT stories.id, stories.body, stories.media_url, stories.media_type,
        stories.created_at, stories.expires_at,
        users.id AS user_id, users.display_name, users.avatar_color, users.avatar_url
      FROM stories
      JOIN users ON users.id = stories.user_id
      WHERE stories.expires_at > ?
      ORDER BY stories.created_at DESC
      LIMIT 50
    `).all(new Date().toISOString())).map(story => ({
      id: story.id,
      user: {
        id: story.user_id,
        name: story.display_name,
        initials: publicUser({
          id: story.user_id,
          display_name: story.display_name,
          email: "",
          avatar_color: story.avatar_color,
          avatar_url: story.avatar_url
        }).initials,
        color: story.avatar_color,
        avatarUrl: story.avatar_url
      },
      text: story.body,
      mediaUrl: story.media_url,
      mediaType: story.media_type,
      createdAt: story.created_at,
      expiresAt: story.expires_at
    }));
    response.json({ stories });
  });

  router.post("/stories", requireAuth, upload.single("media"), async (request, response) => {
    const text = typeof request.body.text === "string" ? request.body.text.trim() : "";
    if (text.length > STORY_BODY_LIMIT) {
      throw new HttpError(400, "INVALID_INPUT", `Story must be between 1 and ${STORY_BODY_LIMIT} characters.`);
    }
    if (!text && !request.file) {
      throw new HttpError(400, "INVALID_INPUT", "Write a story or attach a photo or video.");
    }
    const media = request.file
      ? await persistMedia(request.file, request.app.locals.mediaDirectory)
      : request.body.media
        ? await validateBlobMedia(request.body.media)
        : null;
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    try {
      await db.prepare(`
        INSERT INTO stories (id, user_id, body, media_url, media_type, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        id,
        request.user.id,
        text || (media.type.startsWith("video/") ? "Shared a video." : "Shared a photo."),
        media?.url ?? null,
        media?.type ?? null,
        expiresAt
      );
    } catch (error) {
      if (media) await deleteMedia(media);
      throw error;
    }
    events.publish("story.created", { id });
    response.status(201).json({
      story: {
        id,
        user: publicUser(request.user),
        text: text || (media.type.startsWith("video/") ? "Shared a video." : "Shared a photo."),
        mediaUrl: media?.url ?? null,
        mediaType: media?.type ?? null,
        createdAt: new Date().toISOString(),
        expiresAt
      }
    });
  });

  return router;
}
