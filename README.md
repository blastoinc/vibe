# Blasto Vibe

Blasto Vibe is the commercial AI coding workspace. This repository is private.

## Seeded from blastoinc/blasto

These files were copied unchanged from [`blastoinc/blasto`](https://github.com/blastoinc/blasto) `main` (commit `706ec8e`):

- `ai/vibe.mjs` — offline Vibe reviewer for the develop, build and deploy samples
- `ai/test-vibe.mjs` — checks for the Vibe reviewer
- `ai/context.mjs` — helper module imported by `vibe.mjs` and `test-vibe.mjs`
- `ai/vibe-shop.json`, `ai/vibe-shop-replies.json`
- `ai/vibe-steakhouse.json`, `ai/vibe-steakhouse-replies.json`
- `ai/vibe-steakhouse-2.json`, `ai/vibe-steakhouse-2-replies.json`
- `ai/vibe-steakhouse-3.json`, `ai/vibe-steakhouse-3-replies.json`
- `ai/vibe-steakhouse-4.json`, `ai/vibe-steakhouse-4-replies.json`
- `website/public/vibe/` — `blog.css`, `dining.css`, `dinner.jpg`, `post.css`

## Try the samples

```sh
node ai/vibe.mjs steakhouse   # Node 22+
node ai/vibe.mjs shop build
node ai/test-vibe.mjs
```

## Localized sample viewer

Run `node ai/server.mjs` on Node 22 and open http://127.0.0.1:3000/vibe/.
The language selector saves your choice in this browser. The page and
`GET /vibe/api` accept optional `preferred_language` or `locale` query
parameters such as `es-MX`. Without a preference the browser uses device
languages and the server negotiates Accept-Language, falling back to English.
Each review includes the unchanged offline view alongside localized display
fields. The API returns the review time in milliseconds and in server local
time. The viewer formats the timestamp in your own time zone.

Run `node ai/test-i18n.mjs` to check translations and date formatting.

For optional localized CLI display fields alongside the original output,
run `VIBE_LOCALE=es node ai/vibe.mjs steakhouse`.
