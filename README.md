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

## Blasto Vibe Idea Generator

Run `node ai/idea-generator.mjs` with Node 22+ and open <http://127.0.0.1:3000/>.
For a temporary offline preview, open `website/public/vibe/idea-generator.html` directly.

The interview uses active System Context entries and skips covered topics.
You can answer several topics together, for example `Gardening; skills: Python; goals: Sell workshops`.
Creating a project produces a downloadable JSON object with a starter brief and a Blasto inventory.
The inventory starts with no connections or secret references. The offline reviewer still accepts only its built-in samples.

Open **Planning Worksheet** to plan a topic or use **Plan this idea** on a generated idea.
Review the prefilled choices, add notes, and export Markdown at any time.
Submitting a linked plan adds decisions to future starter briefs for that idea. With automatic learning enabled,
Blasto Vibe saves decisions as project learnings. Worksheet notes stay out of System Context.

Create a plan with `POST /api/worksheets` using `topic`, `idea`, or `session_id` with an optional `idea_id`.
List plans with `GET /api/worksheets`. Send an `answers` map keyed by question ID to
`PATCH /api/worksheets/:id` or `POST /api/worksheets/:id/submit`.
Each answer has a `value` and optional `custom` and `note` strings.
`GET /api/worksheets/:id?format=markdown` returns the export in the JSON response’s `markdown` field.

Sessions and worksheets live in memory. To persist context, set `VIBE_CONTEXT_FILE` to a private JSON file path outside the static directory.
This local server has no authentication. Keep it on loopback.
To exchange context with trusted Blasto Core and Blasto Bots servers, configure peer URLs through
`PUT /api/context/system/settings` and call `await contextStore.syncWithPeers()` from the host.
Sync sends the full context, including forgotten entries, so peers can apply deletions.

Run `node --test ai/test-idea-context.mjs` for the context, interview and HTTP tests.
