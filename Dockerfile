FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    TZ=Asia/Jakarta \
    PORT=3050 \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY src ./src
COPY public ./public

RUN mkdir -p /app/data/uploads

EXPOSE 3050

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3050) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
