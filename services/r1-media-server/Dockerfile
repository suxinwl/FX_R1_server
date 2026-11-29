# R1XiaoZhi_MediaServer v2.0.0 —— 斐讯 R1 小智云端媒体服务（对接小柒音乐）
#
#   v2.0.0：
#     · 上游由自建 lxserver 全面切换至小柒音乐（XiaoQi_Music / suxin-music）双路主备
#     · 支持云端单容器部署（127.0.0.1:8100 + Nginx /r1/<r1Key>/ HTTP 直通 + /r1-admin/ HTTPS 后台）
#     · 默认 128k 码率封顶保护 20M/5M 云端带宽，支持路径密钥鉴权与后台一键重置
#
# 构建：  docker build -t r1-media:local .
FROM node:20-alpine

# busybox wget 用于 healthcheck；tzdata 让日志时间对
RUN apk add --no-cache wget tzdata

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund 2>/dev/null || npm i --omit=dev --no-audit --no-fund

COPY . .

# files/ 是持久化数据目录（my_xq.json / r1_key / admin_secret / pool.json / radios.json / quality.json）
RUN mkdir -p /app/files && chown -R node:node /app/files

USER node

EXPOSE 8100

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8100/healthz >/dev/null 2>&1 || exit 1

CMD ["node", "server.js", "--port", "8100"]
