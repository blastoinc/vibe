FROM node:22-alpine AS bundle
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY ai/app-switcher.mjs ai/vibe-server.mjs ai/server.mjs ai/docker-entry.mjs ai/licensing.mjs ai/check-in.mjs ai/help.mjs ai/accounts.mjs ai/core-sso.mjs ai/trust.mjs ai/schedules.mjs ai/signup.mjs ai/turnstile.mjs ai/database.mjs ai/coding.mjs ai/walkthrough.mjs ai/email.mjs ai/vibe.mjs ai/bridge.mjs ai/context.mjs ai/recovery.mjs ai/migrations.mjs ai/storage.mjs ai/vcs.mjs ai/
COPY website/ website/
RUN npx --yes esbuild@0.25.12 ai/vibe-server.mjs --bundle --platform=node --target=node22 --format=esm --minify --legal-comments=none --banner:js="import { createRequire as vibeRequire } from 'node:module'; const require = vibeRequire(import.meta.url);" --outfile=/out/ai/vibe-server.mjs
RUN npx --yes esbuild@0.25.12 ai/docker-entry.mjs --bundle --platform=node --target=node22 --format=esm --minify --legal-comments=none --banner:js="import { createRequire as vibeRequire } from 'node:module'; const require = vibeRequire(import.meta.url);" --outfile=/out/ai/docker-entry.mjs
# Copy static files, then write minified scripts and styles. esbuild names every script .js unless told otherwise.
RUN cp -r website /out/website && find /out/website -type f ! -name '*.html' ! -name '*.json' ! -path '*/vibe/repo-icons/*.svg' -delete
RUN npx --yes esbuild@0.25.12 $(find website -name '*.js' -o -name '*.css') --minify --legal-comments=none --outbase=website --outdir=/out/website
RUN npx --yes esbuild@0.25.12 $(find website -name '*.mjs') --minify --legal-comments=none --outbase=website --outdir=/out/website --out-extension:.js=.mjs

FROM node:22-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=bundle /out/ai/ ai/
COPY --from=bundle /out/website/ website/
COPY LICENSE .
ENV VIBE_HOST=0.0.0.0 VIBE_STATE=/data/vibe-state.json VIBE_DB=/data/vibe-accounts.json PORT=3000
USER node
EXPOSE 3000
CMD ["node", "ai/docker-entry.mjs"]
