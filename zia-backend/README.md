# Ziaflow backend

Hono API designed for Cloudflare Workers. D1 migrations live in `migrations/`.

The API supports expenses, tasks, Google Calendar, AI commands, and a Google
Drive-backed Obsidian vault.

## Commands

```sh
npm run dev
npm test
npm run check
npm run deploy
```

## Local configuration

Copy `.dev.vars.example` to `.dev.vars` and add local-only secrets. Production secrets must be added interactively with `wrangler secret put`.

## Google Drive vault

Google OAuth requests Calendar event access plus the narrow `drive.file` scope.
Ziaflow can only manage Drive files it creates or files the user explicitly
grants to it.

After deploying migration `0004_google_drive_vault.sql`, reconnect Google once
and use these authenticated endpoints:

- `GET /api/vault/status`
- `POST /api/vault/setup`
- `GET /api/vault/files`
- `GET /api/vault/file?path=02%20People%2FPeople.md`
- `PUT /api/vault/file`
- `DELETE /api/vault/file?path=02%20People%2FPeople.md`
- `POST /api/vault/sync`

Drive contains the real Markdown files. D1 stores a searchable cache of their
contents and Drive metadata. Deletes move files to Google Drive trash so they
remain recoverable.

The base API exposes:

- `GET /`
- `GET /api/health`

The D1 binding is configured in `wrangler.jsonc`.
