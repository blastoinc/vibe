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

## Bots ↔ Vibe workspace

From the repository root, start a private local workspace with Node 22 and open
[the project view](http://127.0.0.1:8787/vibe/).

```sh
node --input-type=module -e 'import { createVibeServer } from "./ai/vibe.mjs"; createVibeServer({ file: "vibe.local.json" }).listen(8787, "127.0.0.1")'
```

Keep the snapshot outside version control. Omit `file` for in-memory use.
The server has no authentication. Keep it on loopback or put it behind authenticated access.
For embedding, pass a Fetch `Request` and a reusable `createVibeStore()` to
`await handleVibeRequest(request, store)` to get a Fetch `Response`.

- Discover features at `GET /api/capabilities` or `GET /api/vibe/capabilities`.
  Responses include `ok` and `api_version` (2026-12-22). Errors include
  `error.code`, `error.message` and a top-level `message`.
- List projects at `GET /api/vibe/projects` with optional `q` and `parent_id`.
  POST JSON to the same path with `name`, optional `description` and optional
  `parent_id`. Include `origin` (bots or vibe), `bot_id` and `thread_id` to link chat.
  PATCH `/api/vibe/projects/:id` with name, slug, description, status or context.
- Both clients POST to `/api/vibe/projects/:id/context` and GET the same timeline.
  Send a summary and reuse a stable `event_id` or `id` on retries. For example,
  `{"event_id":"m42","origin":"bots","thread_id":"t7","summary":"Menu approved"}`.
  Refresh the workspace to see remote changes.
- POST to `/api/vibe/projects/:id/actions` with chat identifiers and a `type`.
  Use `title` for create_task, create_artifact or create_subproject and `status`
  for update_status. Tasks and artifacts are queued in the project. Subprojects
  and status changes apply immediately.

## Independent Vibe storage

Setup / Storage edits Vibe's settings independently of core and Bots. GET
`/api/storage/config` for the saved config, providers and field schema.
PUT a complete configuration to that path, or POST it to `/api/storage/test`
for validation without saving. Omit the test body to check saved settings.

```json
{
  "database": { "provider": "d1", "binding": "VIBE_DB", "database_id": "db-1" },
  "object_storage": { "provider": "r2", "binding": "VIBE_FILES", "bucket": "vibe" }
}
```

| Section | Provider | Required fields | Optional fields |
| --- | --- | --- | --- |
| Either | local (default) | — | path |
| database | d1 | binding, database_id | — |
| database | hyperdrive | binding, hyperdrive_id | connection_env |
| object_storage | r2 | binding, bucket | endpoint, prefix |
| object_storage | s3 | bucket, region, access_key_env, secret_key_env | endpoint, prefix |
| object_storage | azure_blob | account, container, credential_env | endpoint, prefix |
| object_storage | gcs | bucket, project_id, credential_env | endpoint, prefix |

Use environment variable names only for connection strings, keys, Azure SAS
or GCS credentials. Use HTTP(S) endpoints without credentials or query strings.
Checks validate structure and names offline. Provider settings are saved for
integration. The local server uses memory or its snapshot file and does not
connect to cloud services or migrate data.
