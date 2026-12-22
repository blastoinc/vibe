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

## Local System Health & Recovery

With Node 22 or later, run `node ai/vibe.mjs --serve` and open
[Settings](http://127.0.0.1:3000/settings). The server listens on loopback.
Set `PORT` to change the port and `VIBE_DATA_DIR` to select a private local
directory (default `~/.blasto/vibe`). Use one server per directory. Local
clients can modify state without authentication. Keep the listener private.

Only server mode manages `state.json`, `recovery.json` and `snapshots/`.
The offline CLI and its checked-in examples remain separate. An unversioned
object starts at schema 0. Schema 1 adds settings and reserves `schema_version`
and `_sha256`. Changes go through the migration engine. New steps must preserve
existing fields until an earlier release has explicitly retired them.
Snapshots contain the entire state and remain on disk until removed.
SHA-256 checks detect corruption but cannot authenticate a local writer.

Startup migrates automatically. A verified pre-migration snapshot is the
rollback target until startup has stayed healthy for one minute or the server
closes cleanly. Creating a snapshot in normal mode also promotes it. Three
early crashes or crash reports within one minute trigger recovery. After
a failed migration or a crash loop, inspect Settings and select **Run migrations**
to retry. **Rollback** restores the selected version exactly. Older versions
remain in safe mode until you run migrations. If verification fails, preserve
the data directory and choose another verified snapshot.

API version `2026-12-22` accepts JSON objects for POST requests.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Inspect schema, safe mode, watchdog and recovery status |
| GET | `/api/migrations/status` | Compare installed and target versions |
| POST | `/api/migrations/run` | Apply migrations or validate with `{"dry_run":true}` |
| GET | `/api/recovery/snapshots` | List snapshots and verification results |
| POST | `/api/recovery/snapshots` | Save current state |
| POST | `/api/recovery/rollback` | Restore `snapshot_id` or the last known good snapshot |
| POST | `/api/recovery/crash-report` | Record one crash |

Run `node --test ai/test-migrations.mjs` and `node ai/test-vibe.mjs` to verify both modes.
