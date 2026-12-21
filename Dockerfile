# ===== 阶段1: 构建前端 =====
FROM node:22-alpine AS builder

WORKDIR /app

# better-sqlite3 在 Alpine 中可能需要从源码编译，构建阶段同样需要 node-gyp 工具链
RUN apk add --no-cache python3 make g++

# 先复制依赖文件，利用 Docker 缓存层
COPY package.json package-lock.json ./
RUN npm ci

# 复制源代码并构建前端
COPY . .
RUN cd client && npx vite build

# ===== 阶段2: 生产镜像 =====
FROM node:22-alpine AS production

WORKDIR /app

# 安装 better-sqlite3 编译依赖 + FFmpeg（视频转码必需）+ yt-dlp（短视频平台链接解析必需）
RUN apk add --no-cache python3 make g++ ffmpeg yt-dlp libheif-tools

# 仅安装生产依赖（保留 python3 以运行 yt-dlp，仅清理 C/C++ 编译工具）
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && apk del make g++

# 从 builder 阶段复制构建产物
COPY --from=builder /app/client/dist ./client/dist

# 复制后端代码
COPY server/ ./server/
COPY shared/ ./shared/
COPY plugin-releases/ ./plugin-releases/
COPY scripts/backup.mjs ./scripts/backup.mjs
COPY tsconfig.json ./

# 创建数据目录
RUN mkdir -p /app/data

# 环境变量
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# 数据持久化
VOLUME ["/app/data"]

# 启动
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "server/index.ts"]
