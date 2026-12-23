FROM node:22-alpine AS bundle
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY ai/vibe-server.mjs ai/licensing.mjs ai/check-in.mjs ai/help.mjs ai/accounts.mjs ai/trust.mjs ai/signup.mjs ai/database.mjs ai/
COPY website/ website/
RUN npx --yes esbuild@0.25.12 ai/vibe-server.mjs --bundle --platform=node --target=node22 --format=esm --minify --banner:js="import { createRequire as vibeRequire } from 'node:module'; const require = vibeRequire(import.meta.url);" --outfile=/out/ai/vibe-server.mjs

FROM node:22-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=bundle /out/ai/ ai/
COPY --from=bundle /src/website/ website/
COPY LICENSE .
ENV VIBE_HOST=0.0.0.0 VIBE_STATE=/data/vibe-state.json PORT=3000
USER node
EXPOSE 3000
CMD ["node", "ai/vibe-server.mjs"]
