# FX_R1_server

斐讯 R1 小智客户端与 **小柒音乐云端媒体服务** 部署集合（**V3.0.0**：全面对接小柒音乐 **6 平台**官方榜单与云端歌单、新增语音 `play_playlist` 精准点播与 R1 `:8080` 现代 Web 控制台，无需爱快 Docker 与 `lxserver`）。

## 目录

- `services/r1-media-server/`：R1XiaoZhi_MediaServer **v3.0.0** 源码（6 平台 `网易云/QQ/酷狗/酷我/咪咕/汽水` 官方榜单 + 云端自建歌单 + 智能榜单意图识别、小柒双路主备、路径密钥鉴权、128k/192k 省带宽封顶、在线有声书与电台）与 Dockerfile。
- `deploy/cloud/`：**推荐云端部署包**，适配 20M 主机（`36.111.42.46 / xq.fz86.cn`）与 5M 备机（`59.36.165.33 / xq.suxinwl.com`），含单容器 Compose、`.env.example` 与 Nginx 模板。
- `clients/Phicomm_R1_XiaoZhi_Client/release/`：**V3.0.0** 安装包（`XiaoZhi_Unisound_V3.0.0.apk` + `XiaoZhi_EchoService_V3.0.0.apk` + `XiaoZhi_SoHost_V2.0.1.apk`）与 ADB 一键安装器（支持无损保留数据升级）。
- `clients/Phicomm_R1_XiaoZhi_Client/source/`：小智客户端源码、smali 基线与构建脚本。
- `tools/R1ConfigWifi/`：R1 热点 Wi-Fi 本地离线配网网页工具（仅在连接 R1 热点时本地使用）。
- `deploy/ikuai/` & `third_party/lxserver/`：历史爱快/洛雪方案归档（已由云端小柒音乐方案替代）。
- `docs/COMPONENTS.md`：组件架构、运行链路、端口与安全边界说明。

## 云端部署（推荐，零爱快依赖）

详见 [`deploy/cloud/README.md`](deploy/cloud/README.md)：

1. 在 20M 主云服务器（`xq.fz86.cn`）进入 `deploy/cloud/`，执行 `mkdir -p files && chown -R 1000:1000 files`。
2. 复制 `.env.example` 为 `.env`，配置管理员密码 `R1_ADMIN_PASSWORD` 与 R1 路径密钥 `R1_ACCESS_KEY`（主上游默认同机回环直连 `http://127.0.0.1:8604/plugins/suxin-music`，备上游自动指向 `https://xq.suxinwl.com/plugins/suxin-music`）。
3. 启动单容器：`docker compose up -d`（国内云主机可用 `-f docker-compose.localbuild.yml up -d --build` 就地构建）。
4. 按 `deploy/cloud/nginx-r1.conf.example` 更新云主机 Nginx（80 端口仅放行 `/r1/` 给 Android 5.1 R1 直连，443 端口新增 HTTPS 管理后台 `/r1-admin/`，原 GoSuxinWL 全站路由不变）。
5. 浏览器打开 `https://xq.fz86.cn/r1-admin/` 登录后台 → 点击「测一下」完成五步自检 → 复制主链 `http://xq.fz86.cn/r1/<r1Key>/index.json`。
6. R1 音箱控制台（`:8080`）音乐源仅保留该地址并重载，即可直接使用（可在 5M 备机 `xq.suxinwl.com` 同构部署热备）。

## 构建镜像与自动化测试

推送 `main` 后，GitHub Actions（`.github/workflows/publish-r1-media.yml`）会先执行 `npm test`，通过后构建并发布：

```text
ghcr.io/suxinwl/fx-r1-media-server:3.0.0
ghcr.io/suxinwl/fx-r1-media-server:latest
```
