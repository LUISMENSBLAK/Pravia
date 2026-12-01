FROM node:22-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
RUN PRISMA_SKIP_POSTINSTALL_GENERATE=true npm ci
COPY prisma ./prisma
RUN ./node_modules/.bin/prisma generate
COPY tsconfig.json ./
COPY src ./src
COPY assets ./assets
RUN npm run build

FROM build AS migrate
CMD ["node", "dist/cli/prismaSafe.js", "migrate", "deploy"]

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apk add --no-cache openssl libreoffice-writer font-liberation libxml2-utils
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
RUN PRISMA_SKIP_POSTINSTALL_GENERATE=true npm prune --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/assets ./assets
# Keep code and dependencies read-only to the application. Legacy local
# finance/project routes also expect the uploads directory at startup.
RUN addgroup -S pravia && adduser -S pravia -G pravia \
  && mkdir -p /data/pravia-storage /app/uploads \
  && chown pravia:pravia /data/pravia-storage /app/uploads \
  && chmod 700 /data/pravia-storage /app/uploads
USER pravia
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- http://127.0.0.1:3001/health >/dev/null || exit 1
CMD ["sh", "-ec", "node dist/cli/renderReleaseMigration.js && exec node dist/index.js"]
