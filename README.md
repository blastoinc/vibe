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

## Run the Blasto Vibe workspace

Use Node 22+ from the repository root.

```sh
node --test ai/workspaces.test.mjs
node ai/vibe-server.mjs
```

Open [your default workspace](http://127.0.0.1:3000/vibe/). To try sharing, create a project and share it with `alex` as a collaborator. Open [Alex’s workspace](http://127.0.0.1:3000/vibe/?user_id=alex&workspace_id=personal) in another tab. An email-only share uses that exact email as the user ID. Saving a share again updates its role.

The local server trusts caller-supplied identities and bot attribution. Keep it local or place it behind an authenticated gateway that sets both identity headers from verified credentials, overrides client values and verifies bot claims. The demo URL parameters let anyone switch identities. The server binds to loopback on `PORT` (default 3000) and saves state to `VIBE_STATE` (default `vibe-state.json`). Use one server process per file.

- `X-Blasto-User-Id` and `X-Blasto-Workspace-Id` take precedence over query parameters and then JSON fields named `user_id` and `workspace_id`. Both default to `default`. For shares, the body's `user_id` is the recipient. Use `actor_user_id` for the caller in the body.
- `GET /api/projects` lists owned and shared projects. Create with `POST /api/projects` and `{"name":"Shop"}`. Editors and admins can rename with `PATCH /api/projects/:id`. Only admins can delete projects or list and manage shares.
- `GET /api/context` and `GET /api/settings` return private workspace data. Use `PUT` to replace or `PATCH` to merge the corresponding object, for example `{"settings":{"theme":"dark"}}`. Sharing a project never grants access to these objects.
- To publish as a bot, grant its user ID collaborator access and send a request like the following with the project ID from the project list.

```sh
curl http://127.0.0.1:3000/api/projects/PROJECT_ID/activity \
  -H 'X-Blasto-User-Id: build' -H 'Content-Type: application/json' \
  -d '{"author":{"kind":"bot","bot_id":"build","name":"Build bot"},"kind":"review","message":"Preview ready","marked":true,"mark_label":"Review"}'
```
