FROM node:22.18-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080 DATA_DIR=/app/data REFRESH_HOURS=6 RETRY_MINUTES=10
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
# Lists are downloaded at start-up rather than baked in, so a new image never ships stale designations.
# Mount a volume at /app/data to keep the last good copy across restarts.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "src/server.ts"]
