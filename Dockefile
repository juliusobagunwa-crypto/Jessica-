FROM node:20-alpine

RUN apk add --no-cache git

WORKDIR /app

COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
    && npm cache clean --force

COPY . .

RUN mkdir -p /app/auth_info && chown -R node:node /app
USER node

ENV PORT=3000
EXPOSE 3000

VOLUME ["/app/auth_info"]

CMD ["node", "index.js"]
