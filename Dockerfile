FROM node:22-alpine AS bundle
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY ai/app-switcher.mjs ai/assets.mjs ai/compress.mjs ai/session-pass.mjs ai/vibe-server.mjs ai/server.mjs ai/docker-entry.mjs ai/licensing.mjs ai/check-in.mjs ai/help.mjs ai/accounts.mjs ai/core-sso.mjs ai/trust.mjs ai/schedules.mjs ai/signup.mjs ai/turnstile.mjs ai/database.mjs ai/coding.mjs ai/rules-board.mjs ai/coding-copy.mjs ai/chat.mjs ai/attachments.mjs ai/attachment-content.mjs ai/system-context.mjs ai/memory-import.mjs ai/context-redaction.mjs ai/context-prompt.mjs ai/idea-generator.mjs ai/worksheets.mjs ai/walkthrough.mjs ai/email.mjs ai/vibe.mjs ai/bridge.mjs ai/context.mjs ai/recovery.mjs ai/migrations.mjs ai/storage.mjs ai/
COPY blasto/blasto-runtime.mjs blasto/blasto-node.mjs blasto/coding-jobs.mjs blasto/facts.mjs blasto/policy.mjs blasto/projects.mjs blasto/
COPY generated/blasto/program.wasm generated/blasto/program.wasm
COPY website/ website/
RUN npx --yes esbuild@0.25.12 ai/vibe-server.mjs --bundle --platform=node --target=node22 --format=esm --minify --legal-comments=none --banner:js="import { createRequire as vibeRequire } from 'node:module'; const require = vibeRequire(import.meta.url);" --outfile=/out/ai/vibe-server.mjs
RUN npx --yes esbuild@0.25.12 ai/docker-entry.mjs --bundle --platform=node --target=node22 --format=esm --minify --legal-comments=none --banner:js="import { createRequire as vibeRequire } from 'node:module'; const require = vibeRequire(import.meta.url);" --outfile=/out/ai/docker-entry.mjs
# Copy static files, then write minified scripts and styles. esbuild names every script .js unless told otherwise.
RUN cp -r website /out/website && find /out/website -type f ! -name '*.html' ! -name '*.json' ! -path '*/vibe/repo-icons/*.svg' ! -path '*/vibe/fonts/*' -delete
RUN npx --yes esbuild@0.25.12 $(find website -name '*.js' -o -name '*.css') --minify --legal-comments=none --outbase=website --outdir=/out/website
RUN npx --yes esbuild@0.25.12 $(find website -name '*.mjs') --minify --legal-comments=none --outbase=website --outdir=/out/website --out-extension:.js=.mjs
RUN mkdir -p /out/generated/blasto && cp generated/blasto/program.wasm /out/generated/blasto/program.wasm

FROM node:22-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=bundle /out/ai/ ai/
COPY --from=bundle /out/website/ website/
COPY --from=bundle /out/generated/blasto/program.wasm generated/blasto/program.wasm
COPY LICENSE .
ENV VIBE_HOST=0.0.0.0 VIBE_STATE=/data/vibe-state.json VIBE_DB=/data/vibe-accounts.json PORT=3000
USER node
EXPOSE 3000
CMD ["node", "ai/docker-entry.mjs"]
