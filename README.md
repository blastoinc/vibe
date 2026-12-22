# Blasto Vibe

Blasto Vibe is the commercial AI coding workspace. This repository is private.

## Seeded from blastoinc/blasto

These files were copied from [`blastoinc/blasto`](https://github.com/blastoinc/blasto) `main` (commit `706ec8e`). `ai/vibe.mjs` and `ai/test-vibe.mjs` have since added model selection:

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

## Pick models

Put optional flags after the sample and stage:

```sh
node ai/vibe.mjs shop build --flow code
node ai/vibe.mjs shop build --flow code --model claude/opus
node ai/vibe.mjs shop --flow voice --voice-model elevenlabs/eleven_v3
```

In code, pass the same choices last: `rehearse("shop", "build", undefined, undefined, { flow, model, voiceModel })`.

The flow is `chat` (default), `code` or `voice` (conversation mode). Both models default to `auto`; an explicit ID overrides it.
Auto picks `claude/haiku` for chat and voice, `claude/sonnet` for code, and `openai/gpt-realtime-mini` as the voice model.
Every view shows the active `model` and `voice` with their selection, ID, family and speed, whatever the flow.

| Speed | `--model` | `--voice-model` |
| --- | --- | --- |
| fast | `claude/haiku`, `codex/gpt-6-luna`, `gemini/flash-lite` | `openai/gpt-realtime-mini`, `gemini/gemini-live-2.5-flash-native-audio`, `elevenlabs/eleven_flash_v2_5` |
| standard | `claude/sonnet`, `gemini/flash` | `openai/gpt-realtime`, `elevenlabs/eleven_multilingual_v2` |
| deep | `claude/opus`, `codex/gpt-6.2-sol`, `gemini/pro` | `elevenlabs/eleven_v3` |

Chat and coding models follow the presets in `blastoinc/core` (`agent_foreman/presets.py`), where the speeds are the low, medium and high tiers.
Core currently has no voice model defaults, so the voice models are Vibe's own, kept in the `voiceModels` table in `ai/vibe.mjs`.

## Sub-projects and assets

`ai/projects.mjs` organizes projects as plain JSON. Its functions never change their inputs, and each edit returns a new tree:

```js
import { addAsset, addSubproject, attachAsset, listAssets } from "./ai/projects.mjs";

const project = (id, name) => ({ id, name, subprojects: [], assets: [], references: [] });
let app = addSubproject(project("app", "Shop"), "app", project("site", "Shop site"));
app = addAsset(app, "app", {
  id: "logo", name: "Logo", type: "image", mime: "image/png", size: 2048, path: "brand/logo.png",
  metadata: { alt: "Shop logo" }, // optional
});
app = attachAsset(app, "site", "logo");
listAssets(app, "site"); // the logo, stored on app and referenced from site
```

- **Sub-projects:** `addSubproject`, `listSubprojects` (direct children), `findProject` and `removeSubproject`.
- **Assets:** `addAsset`, `listAssets` (stored, then referenced), `removeAsset`, `attachAsset` and `detachAsset`. The type is `image`, `audio`, `video` or `file`.

Project IDs and asset IDs are each unique across the tree. Removing an asset, or a sub-project that stores it, also drops every reference to it.
These are records only; nothing reads or writes the files they describe.

## Push notifications and badges

`ai/notifications.mjs` records push registrations, notifications and unread badges as plain JSON. Nothing is actually sent, and each edit returns a new state:

```js
import { badgeCount, createNotification, markProjectRead, register, totalBadge } from "./ai/notifications.mjs";

let state = { registrations: [], notifications: [] };
state = register(state, { id: "iphone", kind: "apns", token: "0a".repeat(32) });
state = createNotification(state, { id: "built", projectId: "site", title: "Build finished" }, app); // app is the tree above
badgeCount(state, app, "app"); // 1, because site is a sub-project of app
state = markProjectRead(state, app, "app");
totalBadge(state); // 0
```

- **Registrations:** `register`, `unregister` and `listRegistrations`, app-wide. The kind is `web` (an `endpoint` and its `p256dh` and `auth` `keys`), `apns` or `fcm` (a `token`). Registering the same ID, endpoint or token again replaces the old registration.
- **Notifications:** `createNotification` takes an optional `body` and `createdAt` (milliseconds). Pass the project tree to check that the project exists.
- **Badges:** `badgeCount` includes sub-projects, `badges` returns that count for every project, and `totalBadge` counts the whole app.
- **Reading:** `markRead`, `markProjectRead` (includes sub-projects) and `clear` (removes all notifications, keeps registrations).

Unknown registration, notification and project IDs are rejected. Notifications for a project since removed from the tree count only toward `totalBadge`.
State holds device tokens and `auth` keys, so store it privately.
