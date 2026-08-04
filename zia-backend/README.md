# Ziaflow backend

Hono API designed for Cloudflare Workers. D1 migrations live in `migrations/`.

## Commands

```sh
npm run dev
npm test
npm run check
npm run deploy
```

## Local configuration

Copy `.dev.vars.example` to `.dev.vars` and add local-only secrets. Production secrets must be added interactively with `wrangler secret put`.

The initial API exposes:

- `GET /`
- `GET /api/health`

The D1 binding will be added to `wrangler.jsonc` after the `ziaflow-db` database is created.
