# Lichess API UI

Some web UIs for [the Lichess API](https://lichess.org/api), including a Woodpecker-style puzzle trainer backed by SQLite.

## Try it out

[https://lichess.org/api/ui](https://lichess.org/api/ui)

The Woodpecker training module needs the API backend, so it only works on deployments that run `server/` (e.g. Vercel + Turso).

## Run it on your machine

Requirements: Node 24 and pnpm.

```bash
pnpm install
cp .env.example .env   # set TOKEN_ENCRYPTION_KEY and OAUTH_REDIRECT_URL
pnpm migrate          # create the SQLite schema
```

Then run the UI and the API in two terminals:

```bash
pnpm dev        # Vite UI on http://localhost:5173 (proxies /api to :8080)
pnpm dev:server # Hono API on http://localhost:8080
```

### Build for production + preview

```bash
pnpm build
pnpm preview
```

## Woodpecker puzzle training

The module builds repeating puzzle sets from the Lichess puzzle database:

1. Import the puzzle library (one-time, see below).
2. Create a set: pick themes, a rating range, the number of puzzles and repetitions.
3. Solve the set in rounds. Every puzzle is repeated in each round, a wrong move fails it for that round.
4. After the run, the evaluation report ranks your weakest themes and can create a follow-up set from them.

Import the official Lichess puzzle dump (311 MB compressed, ~5M puzzles) into the configured database:

```bash
pnpm import-puzzles

# Smaller options for development:
pnpm import-puzzles --file sample.csv --limit 1000
pnpm import-puzzles --limit 5000
```

The import is idempotent and resumable.

## Configuration

All configuration lives in `.env` (see `.env.example`) and is read by the API server:

- `LICHESS_HOST` - Lichess instance (default `https://lichess.org`)
- `APP_URL`, `OAUTH_CLIENT_ID`, `OAUTH_REDIRECT_URL`, `OAUTH_SCOPES` - OAuth (the redirect URL must be registered for the client)
- `DATABASE_URL`, `DATABASE_AUTH_TOKEN` - `file:local.db` locally, Turso in production
- `TOKEN_ENCRYPTION_KEY` - 32-byte base64 key; Lichess tokens are AES-GCM encrypted at rest

OAuth runs entirely on the server: the browser only receives an HttpOnly session cookie, and Lichess API calls are proxied through the backend.

## Deployment

The UI builds to `dist/` and the API runs as a Vercel function (`api/index.ts`) with `vercel.json` rewrites. Use Turso as the database on Vercel (serverless filesystems are ephemeral):

```bash
turso db create lichess-api-ui
turso db show lichess-api-ui --url          # DATABASE_URL
turso db tokens create lichess-api-ui       # DATABASE_AUTH_TOKEN
```

Then set the environment variables in Vercel and deploy. The OAuth redirect URL must point at the deployed domain (`https://<app>/api/auth/callback`).

## Tests

```bash
pnpm test
## or
pnpm test:watch
```

```bash
# run prettier
pnpm format

# check typescript (frontend + server)
pnpm tsc
```

## Using a development instance of Lila

Set `LICHESS_HOST` in `.env` (for example `http://localhost:8080` or `https://lichess.dev`). If the host differs from the defaults, also add it to the CSP `connect-src` meta tag in `index.html`.
