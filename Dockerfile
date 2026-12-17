# 多阶段构建: builder 编译 + runtime 精简
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
# devDependencies 中的 puppeteer 默认 postinstall 下载 ~150MB Chrome,
# builder 阶段只跑 vite build, 完全不需要浏览器 — 跳过下载省时省带宽
RUN PUPPETEER_SKIP_DOWNLOAD=1 npm ci

COPY . .
RUN npm run build

# runtime 阶段: 仅包含运行时所需文件
FROM node:22-alpine AS runtime
WORKDIR /app

# 复制 package.json + node_modules (生产依赖)
COPY package*.json ./
RUN npm ci --omit=dev

# 复制构建产物 + 服务端代码
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/server ./server
COPY --from=builder /app/public/proto ./public/proto
COPY --from=builder /app/tsconfig.json ./tsconfig.json

EXPOSE 8080
ENV NODE_ENV=production
ENV PORT=8080
ENV LOG_LEVEL=info

# 健康检查
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:8080/health || exit 1

CMD ["node", "server.ts"]
