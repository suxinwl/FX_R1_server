# FX_R1_server 组件说明

本仓库将斐讯 R1 的客户端、对接小柒音乐的云端媒体服务及辅助工具整理为可部署工程。自 **v2.0.0** 起，媒体服务端已全面从 `lxserver` 切换至已部署在云端的 **小柒音乐（`XiaoQi_Music` / `suxin-music`）**，不再依赖爱快 Docker。

## 组件用途

| 组件 | 目录 | 用途 | 运行位置 |
|---|---|---|---|
| R1XiaoZhi_MediaServer v2.0.0 | `services/r1-media-server` | R1 协议适配层，对接小柒音乐双路主备（六大平台搜索/取链/歌词/榜单/有声书）与电台清单 | 云服务器 Docker（`127.0.0.1:8100`） |
| 云端部署套件 | `deploy/cloud` | 20M 主机（`xq.fz86.cn`）与 5M 备机（`xq.suxinwl.com`）单容器 Compose + Nginx 模板 | 云服务器 |
| R1 V2.0.5 发布包 | `clients/Phicomm_R1_XiaoZhi_Client/release` | APK、ADB 安装器与说明（无需修改 APK 即可直连云端路径密钥地址） | Windows 安装机 / R1 音箱 |
| R1 小智客户端源码 | `clients/Phicomm_R1_XiaoZhi_Client/source` | 设备端客户端、播放器控制台源码与构建脚本 | 构建机 |
| R1ConfigWifi | `tools/R1ConfigWifi` | 连接 R1 热点后向 `192.168.43.1:8989` 提交 Wi-Fi 配置（离线使用，不放 HTTPS 云端） | 本地浏览器 |
| 历史归档 | `deploy/ikuai`、`third_party/lxserver` | 旧版爱快 Docker 与 `lxserver` 源码快照，已由小柒音乐云端方案替代 | 归档参考 |

## 运行链路（v2.0.0 云端架构）

```text
斐讯 R1 音箱（Android 5.1 · V2.0.5）
  └─ GET http://xq.fz86.cn/r1/<r1Key>/index.json
       └─ 云端 Nginx（80 端口仅放行 /r1/，其余全站强制 HTTPS）
            └─ R1XiaoZhi_MediaServer（127.0.0.1:8100）
                 ├─ 路径密钥校验 + 128k/192k 码率封顶 + 电台清单
                 ├─ 主上游（同机回环）: http://127.0.0.1:8604/plugins/suxin-music
                 └─ 备上游（自动容灾）: https://xq.suxinwl.com/plugins/suxin-music
```

## 端口与入口

- **云端公网入口**：
  - `http://xq.fz86.cn/r1/<r1Key>/*`（备用 `http://xq.suxinwl.com/r1/<r1Key>/*`）：供 R1 音箱直连（HTTP 规避 Android 5.1 证书与跨协议 301 问题）。
  - `https://xq.fz86.cn/r1-admin/`：Web 管理后台（仅 HTTPS，需管理员密码登录）。
- **云端本机回环**：
  - `127.0.0.1:8100`：`R1XiaoZhi_MediaServer`（不对外暴露 8100 端口）。
  - `127.0.0.1:8604`：`GoSuxinWL` 宿主（托管 `suxin-music` 插件）。
- **音箱端**：`http://<R1局域网IP>:8080/`（R1 本地 Web 控制台）。

## 数据持久化

- `deploy/cloud/files/`：
  - `r1_key`：R1 路径访问密钥（支持后台一键重置）；
  - `admin_secret`：后台管理员会话 HMAC 签名密钥；
  - `my_xq.json`：小柒音乐主备地址与鉴权配置；
  - `pool.json`：在线随机曲库池缓存；
  - `radios.json`：网络电台清单；
  - `quality.json` / `media_flags.json`：默认音质与可见范围开关。

## 安全边界

- **防公网盗刷**：所有 R1 接口强制校验路径密钥 `<r1Key>`（常量时间比对），非法请求默认返回 `404`；管理后台仅挂载在 HTTPS `/r1-admin/` 并强制密码登录。
- **带宽保护**：默认 `128k`（约 0.13 Mbps/台）并向小柒音乐透传 `maxBitrateKbps`，防止无损流耗尽 20M/5M 云端带宽；同机回环避免公网二次转发。
- **SSRF 防护**：封面代理 `/api/cover` 仅允许代理已配置的小柒音乐主/备节点 Origin。
- **热点配网隔离**：`tools/R1ConfigWifi` 向明文 HTTP `192.168.43.1:8989` 提交 Wi-Fi 密码，只应在设备热点网络下本地打开，切勿托管在强制 HTTPS 域名下。
