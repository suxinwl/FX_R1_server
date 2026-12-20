# FX_R1_server 组件说明（V3.0.0）

本仓库将斐讯 R1 小智客户端、对接小柒音乐的云端媒体服务及辅助工具整理为可部署工程。**V3.0.0** 统一了服务端与音箱端版本号，全面对接云端 **小柒音乐（`Gosuxin_XiaoQiMusic`）** 全部 **6 大音乐平台**（`wy` 网易云、`tx` QQ 音乐、`kg` 酷狗、`kw` 酷我、`mg` 咪咕、`qs` 汽水）榜单与云端歌单，并同步升级 R1 语音点榜能力与 `:8080` Web 控制台体验。

## 组件用途

| 组件 | 目录 | 用途 | 运行位置 |
|---|---|---|---|
| R1XiaoZhi_MediaServer `3.0.0` | `services/r1-media-server` | R1 协议适配层：6 平台实时榜单与口语别名引擎（`charts.js`）、小柒音乐双路主备中继（`xqrelay.js`）、在线随机池（`pool.js`）、路径密钥鉴权、音质封顶、有声书与电台、HTTPS 管理后台（`web/index.html`） | 云服务器 Docker（`127.0.0.1:8100`） |
| 云端部署套件 | `deploy/cloud` | 20M 主机（`qq.suxinwl.com`）单容器 Compose、`.env.example` 与 Nginx 反代模板 | 云服务器 |
| R1 `V3.0.0` 发布包 | `clients/Phicomm_R1_XiaoZhi_Client/release` | `XiaoZhi_Unisound_V3.0.0.apk`（语音 `play_playlist` MCP + 6 平台分源搜歌）、`XiaoZhi_EchoService_V3.0.0.apk`（新版 `:8080` 控制台：6 平台榜单/睡眠定时/悬浮迷你条/双栏响应式/快捷键）、`XiaoZhi_SoHost_V2.0.1.apk` 及 ADB `一键安装.bat` | Windows 安装机 / R1 音箱 |
| R1 小智客户端源码 | `clients/Phicomm_R1_XiaoZhi_Client/source` | `device` / `player` 注入源码、完整 smali 基线、`player.html` 前端与 `build_rel_V300.sh` 构建脚本 | 构建机 |
| R1ConfigWifi | `tools/R1ConfigWifi` | 连接 R1 热点后向 `192.168.43.1:8989` 提交 Wi-Fi 配置（离线使用，不放 HTTPS 云端） | 本地浏览器 |
| 历史归档 | `deploy/ikuai`、`third_party/lxserver` | 旧版爱快 Docker 与 `lxserver` 源码快照，已由云端小柒音乐方案替代 | 归档参考 |

## 20M 主机的 Docker 镜像

| 容器 | 本地镜像 | 版本检查 | 职责 |
|---|---|---|---|
| `R1XiaoZhi_MediaServer` | `r1-media-server:3.0.0` | `http://127.0.0.1:8100/healthz` 的 `ver` | 为斐讯 R1 提供音乐索引和音频流 |
| `XiaoAI_L05C_Gateway` | `xiaoai-l05c-gateway:2.1.0` | `http://127.0.0.1:58092/healthz` 的 `version` | 为小爱 L05C 提供语音点歌和队列管理 |

两项服务独立访问小柒音乐。小爱网关由单独的项目部署。更新 R1 时只操作 `r1-media` 服务，详见[部署指南](../deploy/cloud/README.md)。R1 的 GHCR 预构建镜像为 `ghcr.io/suxinwl/fx-r1-media-server:3.0.0`。

## 运行链路（V3.0.0 云端架构）

```text
斐讯 R1 音箱（Android 5.1 · V3.0.0）
  ├─ :8080 Web 控制台（XiaoZhi_EchoService_V3.0.0.apk）
  │    ├─ 异步代理 6 平台榜单 / 曲目预览 / 热搜词 + 本地睡眠定时
  │    └─ 本地直控播放/队列/音量/闹钟/蓝牙/夜灯 + 反代 :8088
  └─ :8088 语音与媒体引擎（XiaoZhi_Unisound_V3.0.0.apk）
       └─ GET http://qq.suxinwl.com/r1/<r1Key>/{index.json,api/playlists,api/playlist,api/search,r/<src>/<rid>,...}
            └─ 云端 Nginx（80 端口仅放行 /r1/，其余全站与 /r1-admin/ 强制 HTTPS）
                 └─ R1XiaoZhi_MediaServer v3.0.0（127.0.0.1:8100）
                      ├─ 路径密钥校验 + 6 平台榜单引擎 + 128k/192k/320k 码率封顶 + 电台清单
                      ├─ 主上游 https://qq.suxinwl.com/music
                      └─ 可选备用上游（当前未配置）
```

## 端口与入口

- **云端公网入口**：
  - `http://qq.suxinwl.com/r1/<r1Key>/index.json`：供 R1 音箱直连（HTTP 规避 Android 5.1 证书与跨协议 301 问题）。
  - `https://qq.suxinwl.com/r1-admin/`：Web 管理后台（仅 HTTPS，需管理员密码登录）。
- **云端本机回环**：
  - `127.0.0.1:8100`：`R1XiaoZhi_MediaServer`（不对外暴露 8100 端口）。
- **音箱端**：
  - `http://<R1局域网IP>:8080/`：R1 本地 Web 控制台（`com.phicomm.speaker.player`）。
  - `127.0.0.1:8088`：R1 语音本体内部接口（`com.phicomm.speaker.device`）。

## 数据持久化

- `deploy/cloud/files/`：
  - `r1_key`：R1 路径访问密钥（支持后台一键重置）；
  - `admin_secret`：后台管理员会话 HMAC 签名密钥；
  - `my_xq.json`：小柒音乐主备地址与鉴权配置；
  - `pool.json`：6 平台在线随机曲库池缓存（支持后台指定榜单替换）；
  - `radios.json`：网络电台清单；
  - `quality.json` / `media_flags.json`：默认音质与可见范围开关。

## 安全边界

- **防公网盗刷**：所有 R1 接口强制校验路径密钥 `<r1Key>`（常量时间比对），非法请求默认返回 `404`；管理后台仅挂载在 HTTPS `/r1-admin/` 并强制密码登录。
- **带宽保护**：默认 `128k`（约 0.13 Mbps/台）并向小柒音乐透传 `maxBitrateKbps`，限制音频流占用的带宽。
- **SSRF 防护**：封面代理 `/api/cover` 仅允许代理已配置的小柒音乐主/备节点 Origin。
- **热点配网隔离**：`tools/R1ConfigWifi` 向明文 HTTP `192.168.43.1:8989` 提交 Wi-Fi 密码，只应在设备热点网络下本地打开，切勿托管在强制 HTTPS 域名下。
