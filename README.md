# Gather

Gather is a full-stack social feed. The browser UI is plain JavaScript modules; an Express API handles accounts and feed actions; SQLite stores local data and PostgreSQL stores deployed data.

## Requirements

- Node.js 22 or newer
- npm

## Run locally

```powershell
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The development server creates `data/gather.sqlite` and seeds a demo account and sample feed.

- Email: `demo@gather.local`
- Password: `GatherDemo2026!`

Or create an account from the sign-in dialog. Posts, reactions, replies, and stories are stored in SQLite locally and PostgreSQL when deployed. The feed refreshes periodically while open. Posts and 24-hour stories accept JPEG, PNG, GIF, and WebP images, plus MP4 and WebM videos (up to 20 MB per file).

## Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start the development server with Node's file watcher |
| `npm start` | Start the production server |
| `npm run build` | Bundle the Vercel Blob browser upload client |
| `npm test` | Run API and persistence tests |
| `npm run check` | Check server and browser JavaScript syntax |

## Configuration

Copy `.env.example` to `.env` to override local defaults.

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | `development` | Set to `production` for secure cookies and production headers |
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./data/gather.sqlite` | SQLite file path |
| `MEDIA_PATH` | `./data/uploads` | Persistent directory for uploaded media |
| `DATABASE_URL` | unset | Neon PostgreSQL connection string; when set, replaces SQLite |
| `BLOB_READ_WRITE_TOKEN` | unset | Enables direct-to-Vercel-Blob uploads |
| `SEED_DEMO_DATA` | enabled outside production | Seed sample users, stories, and posts on an empty database |

Demo data is disabled by default in production. Set `SEED_DEMO_DATA=true` only when you intentionally want the sample accounts and their shared demo password.

## API

- `GET /api/health` — health check
- `GET /api/config` — safe frontend configuration (demo-account and cloud-upload availability)
- `GET /api/auth/me` — current signed-in user
- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`
- `PUT /api/auth/profile` — update your display name, bio, and profile color
- `PUT /api/auth/profile/avatar` — upload a JPEG, PNG, GIF, or WebP profile picture (up to 5 MB)
- `PUT /api/auth/settings` — persist appearance and live-feed preferences
- `PUT /api/auth/password` — change your password after verifying the current password
- `GET /api/profile` — your profile summary, post/follower counts, and posts
- `GET /api/users/:userId` — a public profile and its posts, without private account details
- `GET /api/posts?filter=for-you&search=...` — feed
- `GET /api/communities` — people and follow status for the signed-in user
- `POST /api/users/:userId/follow` — toggle following a person
- `GET /api/saved` — saved posts for the signed-in user
- `POST /api/posts` — publish a post
- `POST /api/posts` also accepts `multipart/form-data` with optional `text` and one `media` file
- `POST /api/posts/:postId/like` — toggle appreciation
- `POST /api/posts/:postId/comments` — add a reply
- `POST /api/posts/:postId/share` — share with the current circle
- `POST /api/posts/:postId/save` — save or unsave a post
- `GET /api/stories`, `POST /api/stories` — list and add 24-hour stories; story uploads use the same `text` and optional `media` fields

Sign-up and login use HTTP-only, same-site session cookies. Passwords are bcrypt-hashed, session tokens are random and stored as hashes, mutation requests are origin-checked, and authentication and write endpoints are rate-limited.

## Deploy

### Vercel + Neon

This deployment uses Vercel Hobby for the site and API, Neon Free for PostgreSQL, and a public Vercel Blob store for uploads. Neon suspends after inactivity and wakes on the next database request, so the first request can be slower. Free-tier usage limits apply.

1. Push the repository to GitHub and import it into Vercel. Keep the Hobby plan; `vercel.json` configures the API function and static site.
2. Create a Neon project and add its pooled PostgreSQL connection string to the Vercel project as `DATABASE_URL`.
3. In Vercel, create a **public** Blob store connected to the project. Enable the `BLOB_READ_WRITE_TOKEN` environment variable for the deployment.
4. Redeploy after setting both variables. Open `/api/health`, register an account, and test a post and upload.

The deployed database and uploads are separate from the local `data/` folder; local accounts and files are not imported automatically. Do not commit provider tokens.

### Render

1. Push this folder to a Git provider.
2. In Render, create a Blueprint from the repository. `render.yaml` configures a free Node service.
3. Keep `SEED_DEMO_DATA=false` for production. The SQLite database and uploaded media use `/tmp` and are ephemeral; they can be lost when the service restarts, spins down, or redeploys.

For persistent data, use a paid Render instance with a persistent disk and set `DATABASE_PATH` and `MEDIA_PATH` to locations on that disk. SQLite is intended for a single application instance; for a multi-instance deployment, move persistence to a shared database before scaling horizontally.

### Docker

```sh
docker build -t gather .
docker run --rm -p 3000:3000 -v gather-data:/app/data gather
```

The named volume keeps the SQLite database across container replacements. The image exposes port `3000` and includes a health check.
