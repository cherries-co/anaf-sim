# Node runs the TypeScript sources directly (type stripping) — no build step.
FROM node:26-alpine

WORKDIR /app
ENV NODE_ENV=production \
    ANAF_SIM_PORT=3003 \
    ANAF_SIM_DATABASE=/data/anaf-sim.db

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

# The database lives on a volume; an optional config file is read from /config/anaf-sim.json.
RUN mkdir -p /data /config && chown node:node /data
VOLUME /data
USER node
EXPOSE 3003

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3003/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/main.ts"]
