FROM node:22-alpine

RUN apk add --no-cache openssl

WORKDIR /app

COPY package.json tsconfig.json vitest.config.ts ./
RUN npm install --no-audit --no-fund

COPY prisma ./prisma
RUN npx prisma generate --schema=prisma/schema.prisma

COPY src ./src
COPY tests ./tests
RUN npm run build

EXPOSE 3000

CMD ["sh", "-c", "npx prisma db push --schema=prisma/schema.prisma --skip-generate && node dist/server.js"]
