# 云端部署指南（小柒音乐版 · 彻底告别爱快 Docker）

本目录用于将 `R1XiaoZhi_MediaServer v2.0.0` 直接部署在已运行 **GoSuxinWL + 小柒音乐** 的云服务器上：

- **20M 主云服务器**：`36.111.42.46`（域名 `xq.fz86.cn`）
- **5M 备云服务器**：`59.36.165.33`（域名 `xq.suxinwl.com`）

> 无需在爱快部署任何容器，无需部署 `lxserver`，无需改动 `XiaoQi_Music` 代码，无需重刷 R1 V2.0.5 APK。

---

## 一、在 20M 主云主机（`xq.fz86.cn`）部署

```bash
# 1. 拉取仓库（如已存在则 git pull）
git clone https://github.com/suxinwl/FX_R1_server.git /opt/FX_R1_server
cd /opt/FX_R1_server/deploy/cloud

# 2. 准备持久化目录（容器内非 root 用户 uid=1000）
mkdir -p files && chown -R 1000:1000 files

# 3. 创建环境变量配置并填写强密码（可固定一份 R1_ACCESS_KEY 供主备复用）
cp .env.example .env
vim .env

# 4. 启动容器（方式 A：拉取 GHCR 镜像；方式 B：国内云主机就地构建）
docker compose up -d
# 若 GHCR 拉取慢，改用本地构建：
# docker compose -f docker-compose.yml -f docker-compose.localbuild.yml up -d --build

# 5. 验证本机探活（应返回 {"ok":true,"ver":"2.0.0"}）
curl -s http://127.0.0.1:8100/healthz
```

---

## 二、更新云主机 Nginx 配置

参考同目录 [`nginx-r1.conf.example`](./nginx-r1.conf.example)（把 `__DOMAIN__` 替换为 `xq.fz86.cn`）：

- **关键点**：必须将 `listen 80` 与 `listen 443 ssl` 拆分为两个 `server` 块，80 端口仅放行 `/.well-known/acme-challenge/` 和 `/r1/`，其余路径全部 `301` 跳转 HTTPS。
  - 原因：R1 是 Android 5.1 系统，客户端媒体请求未配 `TRUST_ALL` 且不跟进 HTTP→HTTPS 跨协议 301。
- **管理后台**：通过 `https://xq.fz86.cn/r1-admin/`（仅 HTTPS）访问，受 `R1_ADMIN_PASSWORD` 保护。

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

建议把 5M 备机的 `R1_ACCESS_KEY` 设成与 20M 主机一致，故障切换时只需把域名从 `xq.fz86.cn` 改为 `xq.suxinwl.com` 即可。

---

## 四、后台自检与 R1 音箱接入（零刷机）

1. 浏览器打开 `https://xq.fz86.cn/r1-admin/`，使用 `.env` 中设置的 `R1_ADMIN_PASSWORD` 登录。
2. 切到 **「小柒音源 & R1 接入」** 标签页：
   - 点击 **「测一下」** 运行五步自检（主节点 `/healthz` → 备节点 `/healthz` → 鉴权配置 → 搜索 → 取链与流验真），确认全部 ✅；
   - 点击 **「复制主链」** 获取形如 `http://xq.fz86.cn/r1/<r1Key>/index.json` 的地址。
3. 打开斐讯 R1 音箱 Web 控制台（`http://<R1局域网IP>:8080/`），将「音乐源」替换为上述主链（删除旧爱快地址），保存并重载即可语音点歌、听有声书与电台。

---

## 五、常用验证与排障命令

```bash
# 1. 验证 80 端口 /r1/ 直通不跳 301（须返回 HTTP 200）
curl -i "http://xq.fz86.cn/r1/<你的R1_ACCESS_KEY>/index.json" | head -n 20

# 2. 验证未带/错密钥请求被拦截（须返回 404 或 401）
curl -i "http://xq.fz86.cn/r1/wrongkey/index.json" | head -n 10

# 3. 查看容器实时日志
docker logs -f --tail 100 R1XiaoZhi_MediaServer
```
