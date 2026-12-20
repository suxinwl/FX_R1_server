# 云端部署指南（V3.0.0 · 6 平台小柒音乐版）

20M 主机 `qq.suxinwl.com` 运行 GoSuxin + 小柒音乐。R1 媒体服务通过 `https://qq.suxinwl.com/music` 接入六平台榜单和云端歌单，兼容 R1 V3.0.0 和 V2.0.5。当前仅启用主站。

## 一、部署和核对镜像版本

20M 主机使用 **`r1-media-server:3.0.0`**。本目录中的 `docker-compose.localbuild.yml` 指定本地镜像标签，仅使用 `docker-compose.yml` 时则采用 GHCR 镜像 `ghcr.io/suxinwl/fx-r1-media-server:3.0.0`。

### 首次部署

```bash
git clone https://github.com/suxinwl/FX_R1_server.git /opt/fx-r1-media
cd /opt/fx-r1-media/deploy/cloud
mkdir -p files && chown -R 1000:1000 files
cp -n .env.example .env
chmod 600 .env
vim .env
```

设置 `R1_ADMIN_PASSWORD` 强密码。主站采用会员鉴权，请在 `.env` 填写专用服务账号 `XQ_USERNAME` 和 `XQ_PASSWORD`，并核对以下配置。

```dotenv
PUBLIC_BASE=http://qq.suxinwl.com
STANDBY_PUBLIC_BASE=
XQ_PRIMARY_BASE=https://qq.suxinwl.com/music
XQ_STANDBY_BASE=
XQ_AUTH_MODE=member
```

```bash
# 本地构建并启动 R1 服务
docker compose -f docker-compose.yml -f docker-compose.localbuild.yml up -d --build --no-deps r1-media

# 如需使用 GHCR 镜像，改为执行下行
# docker compose up -d --no-deps r1-media
```

### 已有实例更新

保留现有 `.env` 和 `files/`。同机的小爱网关 `XiaoAI_L05C_Gateway` 使用独立的 Compose 文件，两个部署目录都名为 `cloud`。更新时指定服务名，避免使用 `--remove-orphans` 误删另一服务。

若现有本地镜像的 `/healthz` 已报告 `3.0.0`，仅需更正显示标签，先确认新标签尚未被其他镜像占用，再为运行中的镜像添加标签。

```bash
docker image tag "$(docker inspect -f '{{.Image}}' R1XiaoZhi_MediaServer)" r1-media-server:3.0.0
```

```bash
cd /opt/fx-r1-media/deploy/cloud
# 先确认合并后的镜像为 r1-media-server:3.0.0
docker compose -f docker-compose.yml -f docker-compose.localbuild.yml config --images

# 已有对应版本的本地镜像时，仅应用镜像标签或 .env 变更
docker compose -f docker-compose.yml -f docker-compose.localbuild.yml up -d --no-deps --no-build --pull never r1-media
```

若更新了源码或缺少对应镜像，使用首次部署中的本地构建命令。仅重启旧容器不会改变镜像引用或环境变量。

### 验证

```bash
docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' R1XiaoZhi_MediaServer
# 本地构建就绪后应显示 r1-media-server:3.0.0 healthy
curl -fsS http://127.0.0.1:8100/healthz
# 预期返回 {"ok":true,"ver":"3.0.0"}
```

---

## 二、更新云主机 Nginx 配置

参考同目录 [`nginx-r1.conf.example`](./nginx-r1.conf.example)（把 `__DOMAIN__` 替换为实际域名，如 `qq.suxinwl.com`）。已有 GoSuxin 站点请保留原有路由，只合入 R1 相关规则。

- **关键点**：80 端口仅放行 `/.well-known/acme-challenge/` 和带密钥的 `/r1/` 音乐请求，其余路径（含 `/r1-admin/`）全部 `301` 跳转 HTTPS。
  - 原因：R1 为 Android 5.1 系统，客户端媒体请求未配 `TRUST_ALL` 且不跨协议跟随 HTTP→HTTPS 301。
- **流式传输**：`/r1/` 与 `/r1-admin/` 必须设置 `proxy_buffering off;`、`proxy_request_buffering off;` 并透传 `Range` / `If-Range`，否则进度条拖动和 206 流会异常。
- **管理后台**：仅通过 `https://qq.suxinwl.com/r1-admin/` 访问，受 `R1_ADMIN_PASSWORD` 保护。

保存后校验并热重载：

```bash
nginx -t && nginx -s reload
```

---

## 三、可选备用节点

- 另有 R1 媒体服务时，将其 HTTP 地址填入 `STANDBY_PUBLIC_BASE`。后台使用同一把路径密钥生成两条链接，请保证两台 R1 服务的有效密钥一致。留空时后台隐藏备链。
- 另有小柒音乐服务时，将其 API 基址填入 `XQ_STANDBY_BASE`，例如 `https://<备站域名>/music`。上游故障转移由媒体服务处理。单节点模式下自检会跳过备节点。

---

## 四、后台自检与 R1 音箱接入

1. 浏览器打开 `https://qq.suxinwl.com/r1-admin/`，使用 `.env` 中设置的 `R1_ADMIN_PASSWORD` 登录。
2. 切到 **「小柒音源 & R1 接入」** 标签页：
   - 点击 **「测一下」** 运行五步自检（主节点 `/healthz` → 备节点 `/healthz` → 鉴权配置 → 搜索 → 取链与 `206` 音频流验真）；
   - 点击 **「复制主链」** 获取形如 `http://qq.suxinwl.com/r1/<r1Key>/index.json` 的地址。
3. 切到 **「🏆 6 平台榜单」** 标签页，确认网易云 / QQ 音乐 / 酷狗 / 酷我 / 咪咕 / 汽水实时榜单均可预览与试听（可一键将任意榜单设为 R1 默认在线池）。
4. 将斐讯 R1 音箱升级至 **V3.0.0**（使用 `clients/Phicomm_R1_XiaoZhi_Client/release/一键安装.bat` 选择菜单 `[3]` 无损升级），然后打开 `http://<R1局域网IP>:8080/` → 「设置 → 音乐源」仅保留上述主链 → 保存并重载即可。

---

## 五、常用验证与排障命令

```bash
# 1. 验证 80 端口 /r1/ 直通不跳 301（须返回 HTTP 200）
curl -i "http://<域名>/r1/<你的R1_ACCESS_KEY>/index.json" | head -n 20

# 2. 验证全 6 平台榜单目录与口语榜单解析
curl -s "http://<域名>/r1/<你的R1_ACCESS_KEY>/api/playlists" | head -c 400
curl -s "http://<域名>/r1/<你的R1_ACCESS_KEY>/api/playlist?q=%E9%85%B7%E7%8B%97%E7%83%AD%E6%AD%8C%E6%A6%9C&n=10"
curl -s "http://<域名>/r1/<你的R1_ACCESS_KEY>/api/playlist?q=%E7%BD%91%E6%98%93%E4%BA%91%E9%A3%99%E5%8D%87%E6%A6%9C&n=10"
curl -s "http://<域名>/r1/<你的R1_ACCESS_KEY>/api/playlist?q=%E6%B1%BD%E6%B0%B4%E7%83%AD%E6%AD%8C%E6%A6%9C&n=10"

# 3. 验证未带/错密钥请求被拦截（须返回 404）
curl -i "http://<域名>/r1/wrongkey/index.json" | head -n 10

# 4. 查看容器实时日志
docker logs -f --tail 100 R1XiaoZhi_MediaServer
```
