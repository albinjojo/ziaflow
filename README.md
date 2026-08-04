# Ziaflow

Ziaflow is a personal assistant that connects natural-language commands to a calendar, expense tracking, and an Obsidian knowledge base.

## Projects

- `zia-backend` — Hono API deployed as a Cloudflare Worker.
- `zia-frontend` — React and Vite dashboard.

## Development

Use two terminals from the repository root:

```sh
npm run dev:backend
npm run dev:frontend
```

Other useful commands:

```sh
npm test
npm run lint
npm run build
```

Copy each example environment file to its local equivalent before adding secrets. Never commit `.dev.vars` or `.env` files.
