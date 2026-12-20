# R1XiaoZhi_MediaServer v3.0.0 —— 斐讯 R1 小智云端媒体服务（对接小柒音乐）
#
#   v3.0.0 支持六平台榜单与云端歌单
#     · 上游由自建 lxserver 全面切换至小柒音乐（XiaoQi_Music / suxin-music）双路主备
#     · 支持云端单容器部署（127.0.0.1:8100 + Nginx /r1/<r1Key>/ HTTP 直通 + /r1-admin/ HTTPS 后台）
#     · 默认 128k 码率封顶保护 20M/5M 云端带宽，支持路径密钥鉴权与后台一键重置
#
# docker build -t r1-media-server:3.0.0 .
ARG BASE_IMAGE=node:20-alpine
FROM ${BASE_IMAGE}

ARG NPM_REGISTRY=https://registry.npmjs.org
ENV TZ=Asia/Shanghai

WORKDIR /app

# node:20-alpine 内置 busybox wget，无需额外联网 apk add；支持通过 NPM_REGISTRY 加速国内构建
COPY package.json package-lock.json* ./
RUN npm config set registry "${NPM_REGISTRY}" && \
    (npm ci --omit=dev --no-audit --no-fund || npm i --omit=dev --no-audit --no-fund)

COPY . .

# files/ 是持久化数据目录（my_xq.json / r1_key / admin_secret / pool.json / radios.json / quality.json）
RUN mkdir -p /app/files && chown -R node:node /app/files

USER node

EXPOSE 8100

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8100/healthz >/dev/null 2>&1 || exit 1

CMD ["node", "server.js", "--port", "8100"]
