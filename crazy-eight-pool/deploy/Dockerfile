# Multi-stage slim production image for Fly.io / VPS / Docker
# Build from crazy-eight-pool/ directory:
#   docker build -f deploy/Dockerfile -t crazy-eight-pool .
#   docker run -p 3000:3000 crazy-eight-pool

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.js ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src/engine ./src/engine
COPY src/server ./src/server
COPY --from=builder /app/dist ./dist
EXPOSE 3000
CMD ["node", "src/server/index.js"]
