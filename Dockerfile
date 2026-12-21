# 多阶段构建: builder 编译 + runtime 精简
# 固定 22.23 小版本 (满足 engines.node >=22.18), 不浮动到 22-alpine 最新;
# 基础镜像构建/Node 24 兼容性见 README "验证状态" 与本轮审查残余覆盖记录。
FROM node:22.23-alpine AS builder
WORKDIR /app

COPY package*.json ./
# devDependencies 中的 puppeteer 默认 postinstall 下载 ~150MB Chrome,
# builder 阶段只跑 vite build, 完全不需要浏览器 — 跳过下载省时省带宽
RUN PUPPETEER_SKIP_DOWNLOAD=1 npm ci

COPY . .
RUN npm run build

# runtime 阶段: 仅包含运行时所需文件
FROM node:22.23-alpine AS runtime
WORKDIR /app

# 复制 package.json + node_modules (生产依赖)
COPY package*.json ./
RUN npm ci --omit=dev

# 复制构建产物 + 服务端代码
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/server ./server
COPY --from=builder /app/test/harness ./test/harness
COPY --from=builder /app/public/proto ./public/proto
COPY --from=builder /app/tsconfig.json ./tsconfig.json

# S-02: 非 root 运行。战报目录归属 node 用户, 运行时由该用户写入;
# 镜像内不保留 root 进程, 缩小容器内权限面。node:22.23-alpine 内置 node 用户 (uid 1000)。
RUN mkdir -p /app/game-records && chown -R node:node /app

USER node

EXPOSE 8080
ENV NODE_ENV=production
ENV PORT=8080
ENV LOG_LEVEL=info

# 健康检查
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost:8080/health || exit 1

CMD ["node", "server.ts"]
