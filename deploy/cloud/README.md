# 云端部署指南（V3.0.0 · 6 平台小柒音乐版）

本目录用于将 **`R1XiaoZhi_MediaServer v3.0.0`** 直接部署在已运行 **GoSuxinWL + 小柒音乐（`suxin-music`）** 的云服务器上：

- **20M 主云服务器**：`36.111.42.46`（域名 `xq.fz86.cn`）
- **5M 备云服务器**：`59.36.165.33`（域名 `xq.suxinwl.com`）

> 无需爱快 Docker、无需 `lxserver`、零改动 `XiaoQi_Music` 与 `Gosuxinwl`；完整支持 **网易云 / QQ 音乐 / 酷狗 / 酷我 / 咪咕 / 汽水** 全部 6 平台实时榜单、云端歌单与 R1 V3.0.0 语音/网页控制台（并向下兼容旧版 V2.0.5 固件）。

---

## 一、在 20M 主云主机（`xq.fz86.cn`）部署

```bash
# 1. 拉取仓库（如已存在则进入目录执行 git pull）
git clone https://github.com/suxinwl/FX_R1_server.git /opt/FX_R1_server
cd /opt/FX_R1_server/deploy/cloud

# 2. 准备持久化目录（容器内非 root 用户 uid=1000）
mkdir -p files && chown -R 1000:1000 files

# 3. 创建环境变量配置并填写强密码（建议固定一份 R1_ACCESS_KEY 供主备复用）
cp .env.example .env
chmod 600 .env
vim .env

# 4. 启动容器（方式 A：拉取 GHCR 预构建镜像；方式 B：国内云主机推荐就地构建）
docker compose up -d
# 若 GHCR 拉取慢，改用本地构建：
# docker compose -f docker-compose.yml -f docker-compose.localbuild.yml up -d --build

# 5. 验证本机探活（应返回 {"ok":true,"ver":"3.0.0"}）
curl -s http://127.0.0.1:8100/healthz
```

> **鉴权提示**：若小柒音乐后台启用了 `member` 会员鉴权模式，在 `.env` 中设置 `XQ_AUTH_MODE=member` 并填入专用服务号 `XQ_USERNAME` 与 `XQ_PASSWORD`，服务端会自动登录并在 `401` 时无感续签，同时可拉取该账号的云端自建歌单。

---

## 二、更新云主机 Nginx 配置

参考同目录 [`nginx-r1.conf.example`](./nginx-r1.conf.example)（把 `__DOMAIN__` 替换为实际域名，如 `xq.fz86.cn`）：

- **关键点**：必须将 `listen 80` 与 `listen 443 ssl` 拆分为两个 `server` 块，80 端口仅放行 `/.well-known/acme-challenge/` 和 `/r1/`，其余路径（含 `/r1-admin/`）全部 `301` 跳转 HTTPS。
  - 原因：R1 为 Android 5.1 系统，客户端媒体请求未配 `TRUST_ALL` 且不跨协议跟随 HTTP→HTTPS 301。
- **流式传输**：`/r1/` 与 `/r1-admin/` 必须设置 `proxy_buffering off;`、`proxy_request_buffering off;` 并透传 `Range` / `If-Range`，否则进度条拖动和 206 流会异常。
- **管理后台**：仅通过 `https://<域名>/r1-admin/` 访问，受 `R1_ADMIN_PASSWORD` 保护。

保存后校验并热重载：

```bash
nginx -t && nginx -s reload
```

---

## 三、在 5M 备云主机（`xq.suxinwl.com`）部署热备（推荐）

步骤与主机完全一致，仅修改 `.env` 中的节点角色（参见 `.env.example` 中的「场景 B」）：

```dotenv
PUBLIC_BASE=http://xq.suxinwl.com
STANDBY_PUBLIC_BASE=http://xq.fz86.cn
XQ_PRIMARY_BASE=http://127.0.0.1:8604/plugins/suxin-music
XQ_STANDBY_BASE=https://xq.fz86.cn/plugins/suxin-music
```

建议把 5M 备机的 `R1_ACCESS_KEY` 设成与 20M 主机一致，切换备用节点时只需把域名从 `xq.fz86.cn` 改为 `xq.suxinwl.com` 即可。

> **跨机故障转移放行说明**：如果云主机开启了宝塔 WAF 或安全组互访策略，请在两台主机中互相放行对方公网 IP 访问 `443` 端口，确保五步自检中的「② 备节点 `/healthz`」联通。

---

## 四、后台自检与 R1 音箱接入

1. 浏览器打开 `https://<你的域名>/r1-admin/`，使用 `.env` 中设置的 `R1_ADMIN_PASSWORD` 登录。
2. 切到 **「小柒音源 & R1 接入」** 标签页：
   - 点击 **「测一下」** 运行五步自检（主节点 `/healthz` → 备节点 `/healthz` → 鉴权配置 → 搜索 → 取链与 `206` 音频流验真）；
   - 点击 **「复制主链」** 获取形如 `http://<你的域名>/r1/<r1Key>/index.json` 的地址。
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

# 4. 查看容器实时日志与版本更新
docker logs -f --tail 100 R1XiaoZhi_MediaServer
# 更新到最新版本：
# git pull && docker compose -f docker-compose.yml -f docker-compose.localbuild.yml up -d --build
```
