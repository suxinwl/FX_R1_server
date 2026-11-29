# FX_R1_server（V3.0.0）

斐讯 R1 小智客户端与 **小柒音乐云端媒体服务** 一体化工程（**全栈统一版本 V3.0.0**）。

全面对接云端 **小柒音乐（`XiaoQi_Music` / `suxin-music`）** 全部 **6 大音乐平台**（网易云 `wy` / QQ 音乐 `tx` / 酷狗 `kg` / 酷我 `kw` / 咪咕 `mg` / 汽水 `qs`）与云端自建歌单，无需爱快 Docker 与 `lxserver`，提供 **云端媒体服务 + 语音精准点榜 APK + 现代 R1 `:8080` Web 控制台 APK** 完整体验。

---

## 目录导航

- [一、V3.0.0 核心特性](#一v300-核心特性)
- [二、架构与版本对照](#二架构与版本对照)
- [三、完整部署说明](#三完整部署说明)
  - [3.1 云端媒体服务部署（20M 主机 + 5M 备机）](#31-云端媒体服务部署20m-主机--5m-备机)
  - [3.2 云主机 Nginx 配置（80/443 分离）](#32-云主机-nginx-配置80443-分离)
  - [3.3 云端管理后台初始化与五步自检](#33-云端管理后台初始化与五步自检)
  - [3.4 斐讯 R1 音箱配网、安装与无损升级](#34-斐讯-r1-音箱配网安装与无损升级)
  - [3.5 （可选）从源码自行编译 V3.0.0 APK](#35-可选从源码自行编译-v300-apk)
- [四、完整使用说明](#四完整使用说明)
  - [4.1 语音点播口令速查](#41-语音点播口令速查)
  - [4.2 斐讯 R1 `:8080` Web 控制台使用指南](#42-斐讯-r1-8080-web-控制台使用指南)
  - [4.3 云端 Web 管理后台（`/r1-admin/`）使用指南](#43-云端-web-管理后台r1-admin使用指南)
- [五、常用运维、接口速查与排障](#五常用运维接口速查与排障)
- [六、自动化测试与 CI 发布](#六自动化测试与-ci-发布)
- [七、安全与仓库边界说明](#七安全与仓库边界说明)

---

## 一、V3.0.0 核心特性

1. **全 6 平台实时榜单 & 云端歌单（零改动小柒音乐源码）**
   - 完整接入 **网易云（`wy`）、QQ 音乐（`tx`）、酷狗（`kg`）、酷我（`kw`）、咪咕（`mg`）、汽水（`qs`，含 `qs_hot` 汽水热歌榜）** 实时官方榜单（30 分钟动态目录缓存 + 静态兜底表 + 15 分钟曲目缓存）与小柒云端自建歌单。
   - 支持自然口语别名精准匹配（如「酷狗热歌榜」→ `kg:8888` 酷狗 TOP500、「网易云飙升榜」→ `wy:19723756`、「汽水热歌榜」→ `qs:qs_hot`、「我的歌单」等）。
   - `/api/search` 内置榜单意图识别，兼容未升级的旧版 R1 固件直接搜榜名。
2. **R1 语音精准点榜（`XiaoZhi_Unisound_V3.0.0.apk`）**
   - 新增 MCP 工具 `self.r1player.play_playlist`，支持按序/随机整榜入列、指定曲目数、从任意第 K 首起播；全批采用 `/r/<src>/<rid>` 惰性地址，秒级起播不卡顿。
   - 同步支持 6 平台分源在线搜索（`all / wy / tx / kg / kw / mg / qs`）。
3. **R1 `:8080` Web 控制台体验全面升级（`XiaoZhi_EchoService_V3.0.0.apk`）**
   - **🏆 6 平台热门榜单 & 云端歌单卡片**：顶部精选快捷一键播 + 6 平台标签页浏览 + 曲目预览弹窗（顺序/随机播整榜、点第 K 首顺序播整榜、单曲 `☆` 收藏）。
   - **云端优先 6 平台分源搜歌**：平台芯片筛选 + 热搜词一键搜 + 命中榜单横幅一键播整榜。
   - **设备端睡眠定时**：在音箱本机独立倒计时（15/30/45/60/90/自定义分钟 或「播完当前这首」），关闭网页、锁屏也准时暂停。
   - **悬浮迷你播放条 + 音量微调/静音 + 队列筛选 + 在线换一批**：跨页切歌不折返，保留防误触滑块的同时补齐 `−`/`+` 单格微调与一键静音。
   - **桌面端双栏响应式 & PC 快捷键**：`>=900px` 自动切换左控右队列双栏与悬浮药丸底栏，支持键盘快捷键控制；移动端体验保持轻快顺手。
   - 修复更换音乐源后 `WebSrv.sNasBase` 陈旧缓存问题。
4. **云端单容器高可用与带宽安全保护**
   - 仅监听 `127.0.0.1:8100`，通过同机回环直连 `GoSuxinWL:8604`（零额外公网绕行），支持主/备双节点自动容灾。
   - 路径密钥 `/r1/<r1Key>/*` 常量时间鉴权、后台仅限 HTTPS `/r1-admin/` 登录、默认 `128k` 省带宽封顶（支持 `128k / 192k / 320k` 切换）、封面代理 SSRF 校验。

---

## 二、架构与版本对照

### 运行链路

```text
斐讯 R1 音箱（Android 5.1 · V3.0.0）
  ├─ 局域网 Web 控制台：http://<R1_IP>:8080/（XiaoZhi_EchoService_V3.0.0.apk）
  └─ 媒体/榜单/语音后端：GET http://<云端域名>/r1/<r1Key>/*（XiaoZhi_Unisound_V3.0.0.apk）
       └─ 云端 Nginx（80 端口仅放行 /r1/，其余全站与 /r1-admin/ 强制 HTTPS）
            └─ R1XiaoZhi_MediaServer v3.0.0（127.0.0.1:8100）
                 ├─ 路径密钥校验 + 6 平台榜单缓存 + 128k/192k/320k 码率封顶 + 电台清单
                 ├─ 主上游（同机回环）: http://127.0.0.1:8604/plugins/suxin-music
                 └─ 备上游（自动容灾）: https://<备节点域名>/plugins/suxin-music
```

### 仓库目录与组件版本

| 模块 / 目录 | 版本 | 说明 |
|---|---|---|
| [`services/r1-media-server/`](services/r1-media-server/) | `3.0.0` | 云端媒体服务源码（`server.js` / `xqrelay.js` / `charts.js` / `pool.js` / `web/index.html`）与 `Dockerfile` |
| [`deploy/cloud/`](deploy/cloud/) | `3.0.0` | 云端单容器部署包（`docker-compose.yml`、`docker-compose.localbuild.yml`、`.env.example`、`nginx-r1.conf.example`） |
| [`clients/Phicomm_R1_XiaoZhi_Client/release/`](clients/Phicomm_R1_XiaoZhi_Client/release/) | `V3.0.0` | 发布安装包（`XiaoZhi_Unisound_V3.0.0.apk` + `XiaoZhi_EchoService_V3.0.0.apk` + `XiaoZhi_SoHost_V2.0.1.apk`）与 `一键安装.bat` |
| [`clients/Phicomm_R1_XiaoZhi_Client/source/`](clients/Phicomm_R1_XiaoZhi_Client/source/) | `V3.0.0` | R1 客户端 Java 源码、完整 smali 基线、`player.html` 与 `build_rel_V300.sh` 构建脚本 |
| [`tools/R1ConfigWifi/`](tools/R1ConfigWifi/) | 离线工具 | 连接 R1 热点后配置 Wi-Fi 的本地离线网页工具 |
| [`docs/COMPONENTS.md`](docs/COMPONENTS.md) | `3.0.0` | 组件架构、持久化文件、端口与安全边界详解 |
| [`deploy/ikuai/`](deploy/ikuai/) & [`third_party/lxserver/`](third_party/lxserver/) | 归档 | 历史爱快 Docker / 洛雪方案归档（已由云端小柒音乐方案替代） |

---

## 三、完整部署说明

### 前置条件

- **云服务器端**：已部署运行 **GoSuxinWL + 小柒音乐（`suxin-music`）**（监听 `127.0.0.1:8604`），已安装 Docker / Docker Compose 与 Nginx（配好域名 HTTPS 证书）。
- **斐讯 R1 音箱端**：固件版本为 **3448**，已开启 ADB 网络调试（端口 `5555`），与操作电脑位于同一局域网。

---

### 3.1 云端媒体服务部署（20M 主机 + 5M 备机）

详细步骤也可参阅 [`deploy/cloud/README.md`](deploy/cloud/README.md)。

#### 1) 在主云服务器（示例：`xq.fz86.cn`）拉取代码并准备目录

```bash
git clone https://github.com/suxinwl/FX_R1_server.git /opt/FX_R1_server
cd /opt/FX_R1_server/deploy/cloud

# 容器内以非 root 用户 uid=1000 运行，必须先赋权持久化目录
mkdir -p files && chown -R 1000:1000 files
```

#### 2) 创建并填写 `.env`

```bash
cp .env.example .env
chmod 600 .env
vim .env
```

核心环境变量说明（**切勿将真实 `.env` 提交至 Git**）：

| 变量 | 示例 / 说明 |
|---|---|
| `R1_BIND_PORT` | `8100`（仅绑定 `127.0.0.1`，不向公网暴露） |
| `R1_ADMIN_PASSWORD` | 云端管理后台登录强密码（用于登录 `https://<域名>/r1-admin/`） |
| `R1_ACCESS_KEY` | R1 路径访问密钥（8–128 位字母/数字/`_`/`-`；留空则首次启动自动随机生成，建议主备机填同一密钥以便无感切换） |
| `R1_HIDE_UNAUTH` | `1`（密钥缺失或错误时直接返回 `404` 隐藏接口） |
| `DEFAULT_QUALITY` | `128k`（推荐，约 0.13 Mbps/台；可选 `192k` / `320k`） |
| `PUBLIC_BASE` | 本节点对外 HTTP 域名，如 `http://xq.fz86.cn` |
| `STANDBY_PUBLIC_BASE` | 备节点对外 HTTP 域名，如 `http://xq.suxinwl.com` |
| `XQ_PRIMARY_BASE` | 主小柒音乐上游，推荐同机回环：`http://127.0.0.1:8604/plugins/suxin-music` |
| `XQ_STANDBY_BASE` | 备小柒音乐上游，如 `https://xq.suxinwl.com/plugins/suxin-music` |
| `XQ_AUTH_MODE` | 与小柒音乐一致：`open` / `passcode` / `member` |
| `XQ_USERNAME` / `XQ_PASSWORD` | 当 `XQ_AUTH_MODE=member` 时填写专用服务号账号密码（自动登录并在 401 时续签） |

#### 3) 启动单容器

```bash
# 方式 A：直接拉取 GHCR 预构建镜像（ghcr.io/suxinwl/fx-r1-media-server:3.0.0）
docker compose up -d

# 方式 B：国内云主机推荐就地构建（使用 docker-compose.localbuild.yml）
docker compose -f docker-compose.yml -f docker-compose.localbuild.yml up -d --build
```

#### 4) 验证本机健康检查

```bash
curl -s http://127.0.0.1:8100/healthz
# 预期返回：{"ok":true,"ver":"3.0.0"}
```

#### 5) 部署热备节点（如 5M 备机 `xq.suxinwl.com`）

步骤完全一致，仅需在 `.env` 中对调 `PUBLIC_BASE`、`STANDBY_PUBLIC_BASE` 与 `XQ_STANDBY_BASE`（保留与主机一致的 `R1_ACCESS_KEY`）。

> 若两台云主机之间开启了宝塔 WAF 或安全组互访限制，请在双方安全组/WAF 白名单中互相放行对方公网 IP 的 `443` 端口，以启用跨机自动故障转移。

---

### 3.2 云主机 Nginx 配置（80/443 分离）

参考模板 [`deploy/cloud/nginx-r1.conf.example`](deploy/cloud/nginx-r1.conf.example)，将 `__DOMAIN__` 替换为实际域名：

- **80 端口**：仅放行 `/.well-known/acme-challenge/` 和 `/r1/`（反代到 `http://127.0.0.1:8100`，**关闭缓冲 `proxy_buffering off` 并透传 `Range` / `If-Range`**），其余所有路径（含 `/r1-admin/`）强制 `301` 跳转 HTTPS。
  - *原因*：斐讯 R1 运行 Android 5.1，内置媒体客户端不信任新根证书且不会自动跨协议跟随 HTTP→HTTPS 301。
- **443 端口**：新增 `/r1-admin/`（反代到 `http://127.0.0.1:8100/` 并携带 `X-Forwarded-Prefix: /r1-admin`）与 `/r1/`，原有 GoSuxinWL / 小柒音乐 / 小柒影视全站路由零改动。

校验并重载 Nginx：

```bash
nginx -t && nginx -s reload
```

---

### 3.3 云端管理后台初始化与五步自检

1. 浏览器访问 `https://<你的域名>/r1-admin/`，输入 `.env` 中配置的 `R1_ADMIN_PASSWORD` 登录。
2. 在 **「小柒音源 & R1 接入」** 标签页点击 **「测一下」**，依次核验五步自检：
   - ① 主节点 `/healthz` → ② 备节点 `/healthz` → ③ 鉴权与配置 → ④ 多源搜索实测 → ⑤ 取链与 `HTTP 206` 音频流验真。
3. 在 **「🏆 6 平台榜单」** 标签页确认 6 平台实时榜单均能正常拉取并试听。
4. 点击 **「复制主链」** 获取形如 `http://<你的域名>/r1/<r1Key>/index.json` 的 R1 专用音乐源地址。

---

### 3.4 斐讯 R1 音箱配网、安装与无损升级

#### 1) 首次 Wi-Fi 配网（如音箱尚未联网）

1. 让 R1 进入热点配网模式，电脑或手机连接 R1 热点。
2. 本地直接用浏览器打开 [`tools/R1ConfigWifi/index.html`](tools/R1ConfigWifi/index.html)（切勿部署在 HTTPS 域名下），填写家庭 Wi-Fi 名称与密码并提交至 `192.168.43.1:8989`。

#### 2) 安装或无损升级到 V3.0.0

进入 [`clients/Phicomm_R1_XiaoZhi_Client/release/`](clients/Phicomm_R1_XiaoZhi_Client/release/) 目录，双击运行 **`一键安装.bat`**（请使用 Windows CMD / PowerShell，不要用 Git Bash）：

1. 输入音箱 ADB 地址（例如 `192.168.8.33:5555`）连接音箱。
2. 按场景选择菜单项：
   - **首次安装**：选择 **`[1] 一键安装`**，依次安装 `XiaoZhi_Unisound_V3.0.0.apk`、`XiaoZhi_EchoService_V3.0.0.apk`、`XiaoZhi_SoHost_V2.0.1.apk` 并自动拉起服务。
   - **从 V2.0.5 等旧版升级（推荐）**：选择 **`[3] 仅更新主程序（保留所有个人数据）`**，自动无损覆盖升级语音客户端与 `:8080` Web 控制台，**完整保留你的收藏歌单、闹钟、听书进度与服务器设置**。
3. 安装完成后，浏览器打开 `http://<R1局域网IP>:8080/`：
   - 首次安装：在「设置」页完成小智 6 位激活码绑定（自建小智服务器可用脚本菜单填写 OTA/WS 地址）。
   - 配置云端音乐源：在「设置 → 音乐源」中仅保留步骤 3.3 复制的 `http://<你的域名>/r1/<r1Key>/index.json`（删除旧爱快地址），保存并点击「重载索引」即可。
   - 若旧浏览器曾打开过旧版控制台，页面顶部会弹出黄色 **「页面已过时」** 横幅，点击即可自动注销旧 Service Worker 并强刷新版 UI。

---

### 3.5 （可选）从源码自行编译 V3.0.0 APK

本仓库已包含完整的 V3.0.0 客户端 Java 源码、完整 smali 基线与构建脚本，可在 Windows（Git Bash）或 Linux 下复现构建：

1. 准备外部工具链目录（如 `E:/_r1_tools`，**勿放入 Git 仓库内**），包含：
   - JDK 17（`javac` / `jar` / `java`）与 Python 3、Node.js 18+、OpenSSL
   - `android.jar`（Android SDK Platform 34+）
   - `r8.jar`（Android build-tools `d8.jar`，含 D8/R8 类）
   - `smali/` 目录（`smali-2.5.2.jar`、`baksmali-2.5.2.jar`、`dexlib2-2.5.2.jar`、`guava-25.1-android.jar`、`jcommander-1.72.jar`、`commons-cli-1.4.jar`、`antlr-runtime-3.5.2.jar`、`util-2.5.2.jar`）
2. 环境体检与编译（Git Bash）：

```bash
export R1_TOOLS="E:/_r1_tools"
export PY="python"

# 1) 检查编译环境
bash clients/Phicomm_R1_XiaoZhi_Client/source/04-build-scripts/build_check.sh

# 2) 构建语音客户端 XiaoZhi_Unisound_V3.0.0.apk（含静态/DEX 自检 + Janus 拼包 + v1 验签）
bash clients/Phicomm_R1_XiaoZhi_Client/source/04-build-scripts/device/build_rel_V300.sh

# 3) 构建 :8080 控制台 XiaoZhi_EchoService_V3.0.0.apk（含 JS 语法检查 + 静态自检 + Janus 校验）
bash clients/Phicomm_R1_XiaoZhi_Client/source/04-build-scripts/player/build_rel_V300.sh
```

---

## 四、完整使用说明

### 4.1 语音点播口令速查

唤醒小智后可直接说出以下自然口令：

| 场景 | 示例口令 | 对应能力 / 行为 |
|---|---|---|
| **6 平台官方榜单** | 「播放酷狗热歌榜」「放一下网易云飙升榜」「播放 QQ 热歌榜」「听一下汽水热歌榜」「播放酷我热歌榜」「播放咪咕热歌榜」「播放抖音热歌榜」 | 触发 `play_playlist`，默认按榜单原序整批入列并秒级起播 |
| **随机/限量播榜单** | 「随机播放网易云热歌榜」「随机播放酷狗 TOP500」「放 20 首 QQ 新歌榜」 | 自动传入 `shuffle=true` / `count=20` |
| **云端自建歌单** | 「播放我的歌单」「播放云端歌单《深夜开车》」 | 匹配小柒音乐云端自建/红心歌单并整批播放 |
| **点播单曲 / 歌手** | 「播放周杰伦的晴天」「连播陈奕迅的歌」 | 本地曲库优先，缺失时自动 6 平台在线点播 |
| **随便听 / 换一批** | 「随便放点音乐」「随机播放在线音乐」 | 从 6 平台热门在线池随机拉取一批连播 |
| **音乐收藏** | 「收藏这首歌」「取消收藏」「播放我喜欢的歌」 | 同步至 R1 本地收藏主本（重启音箱不丢） |
| **有声书 / 听书** | 「播放凡人修仙传」「继续听道诡异仙」「下一集」 | 支持整本集表缓存与按书记忆「第几集 + 第几秒」续播 |
| **闹钟 & 灯光** | 「每天早上七点叫我」「关闭闹钟」「开启夜灯」「关掉夜灯」 | 闹钟独立于语音开关照常响铃；夜灯支持顶/底分区与亮度调节 |

---

### 4.2 斐讯 R1 `:8080` Web 控制台使用指南

浏览器打开 `http://<R1局域网IP>:8080/`（支持手机与电脑自适应访问，支持添加 PWA 桌面快捷方式）：

#### 1) 播放页（Tab 1）
- **核心播控**：封面转碟 + 实时码率/格式/采样率展示 + 可拖动进度条 + 折叠同步歌词 + 顺序/随机/单曲循环切换。
- **快捷操作**：`随便听`、`在线换一批`（立刻从 6 平台随机拉新一批）、`定时`（打开设备端睡眠定时弹窗）、`歌词`、`停止`、`重载索引`。
- **设备端睡眠定时**：支持 `15 / 30 / 45 / 60 / 90 分钟`、自定义 `1–240 分钟` 或 **`播完当前这首`** 自动暂停；定时激活时顶栏显示琥珀色倒计时胶囊（运行在 R1 本机，关掉网页/锁屏照常触发）。
- **音量控制**：保留防误触滑块（拖动仅预览，点「应用」生效，3 秒未点自动还原）的同时，新增 **`−` / `+` 单格即时微调** 与 **`🔊/🔇` 一键静音/恢复**。
- **播放队列**：顶部新增 **队列内实时筛选框**，上百首队列秒搜定位；点击「定位当前」滚动到正在播放曲目；长按任意歌名可进入重链接模式挑选更准的在线版本。

#### 2) 音乐页（Tab 2）
- **🏆 热门榜单 & 云端歌单**：
  - 顶部精选快捷标签点一下直接按序播整榜；
  - 平台标签栏支持切换 **`精选 / 网易云 / QQ音乐 / 酷狗 / 酷我 / 咪咕 / 汽水 / 云端歌单`**；
  - 点击卡片右侧 `▶` 直接顺序播放整榜；点击卡片主体打开 **曲目预览弹窗**（支持弹窗内搜索筛选、「顺序播放全部」「随机播放全部」、点击任意第 K 首从该首起顺序播整榜、单曲 `☆` 收藏）。
- **搜索曲库（6 平台分源）**：
  - 顶部平台筛选芯片支持 **`聚合 / 网易云 / QQ / 酷狗 / 酷我 / 咪咕 / 汽水`**；
  - 下方自动展示 **热搜词**，点一下即搜；
  - 搜榜单名时顶部出现命中横幅，一键「顺序播整榜」；点「全部载入播放列表」整批入列。
- **电台 / 我的收藏 / 节目（有声书）/ 直链播放**：完整支持收藏 txt 备份与上传、在线与本地有声书选集续播、电台一键连播。

#### 3) 全局悬浮迷你播放条 & PC 快捷键
- **悬浮迷你条**：切换到「音乐 / 闹钟 / 设置」页且当前有曲目时自动浮现于底部导航栏上方，支持随时暂停/播放、切下一首或一键回到播放页。
- **桌面端快捷键**（非输入框聚焦时生效）：

| 按键 | 功能 |
|---|---|
| `Space` | 播放 / 暂停 |
| `←` / `→` | 上一首 / 下一首 |
| `↑` / `↓` | 音量 `+1` / `-1` |
| `M` | 静音 / 恢复原音量 |
| `/` | 跳转音乐页并聚焦搜索框 |
| `Esc` | 关闭当前打开的弹窗 |

---

### 4.3 云端 Web 管理后台（`/r1-admin/`）使用指南

浏览器打开 `https://<你的域名>/r1-admin/` 登录后可使用：

- **🏆 6 平台榜单**：按 `精选 / 网易云 / QQ音乐 / 酷狗 / 酷我 / 咪咕 / 汽水 / 云端歌单` 浏览与试听曲目，点击 **「设为默认在线池」** 可将任意榜单直接替换成 R1 默认在线随机池。
- **小柒音源 & R1 接入**：配置主/备小柒音乐节点地址与鉴权方式，一键执行五步链路自检，复制主/备 R1 音乐源链接或一键重置 `r1Key`（旧密钥立即失效）。
- **音质与带宽控制**：在线切换 `128k`（省带宽推荐）/ `192k` / `320k`，自动向小柒音乐透传 `maxBitrateKbps`。
- **电台管理**：在线增删改网络直播电台列表（`radios.json`），实时下发给 R1 音箱。

---

## 五、常用运维、接口速查与排障

### 常用验证命令（将 `<域名>` 与 `<r1Key>` 替换为实际值）

```bash
# 1. 容器健康检查（须返回 {"ok":true,"ver":"3.0.0"}）
curl -s http://127.0.0.1:8100/healthz

# 2. 验证 80 端口 /r1/ 直通返回 HTTP 200（不可 301 跳转）
curl -i "http://<域名>/r1/<r1Key>/index.json" | head -n 20

# 3. 验证 6 平台榜单目录与口语别名解析
curl -s "http://<域名>/r1/<r1Key>/api/playlists" | head -c 400
curl -s "http://<域名>/r1/<r1Key>/api/playlist?q=%E9%85%B7%E7%8B%97%E7%83%AD%E6%AD%8C%E6%A6%9C&n=10"
curl -s "http://<域名>/r1/<r1Key>/api/playlist?q=%E6%B1%BD%E6%B0%B4%E7%83%AD%E6%AD%8C%E6%A6%9C&n=10"

# 4. 验证非法/错误密钥被拦截（须返回 404）
curl -i "http://<域名>/r1/wrongkey/index.json" | head -n 10

# 5. 查看容器实时日志
docker logs -f --tail 100 R1XiaoZhi_MediaServer
```

### 常见排障

- **R1 音箱加载音乐源失败 / 拉不到歌**：检查 `curl -i http://<域名>/r1/<r1Key>/index.json` 是否为 `200`（若出现 `301` 跳转 HTTPS，说明 Nginx 80 端口未按 `nginx-r1.conf.example` 放行 `/r1/`）。
- **更新后 `:8080` 界面仍是旧版**：点击页面顶部黄色「页面已过时」横幅（会自动注销旧 Service Worker 并强刷），或按 `Ctrl+F5` 强制刷新。
- **更换音乐源地址后榜单列表没更新**：在播放页点一次「重载索引」即可立即清空 `sNasBase` 与榜单缓存并拉取新源。
- **五步自检第 ② 步备节点报 `fetch failed`**：通常为两台云主机之间的宝塔 WAF / 安全组拦截互访，不影响本机回环直连与 R1 公网直连；放行双机 IP 互访即可恢复跨机自动容灾。

---

## 六、自动化测试与 CI 发布

本地运行全链路集成测试（需 Node.js 20+）：

```bash
cd services/r1-media-server
npm test
# 或直接执行：node --test _tests/xq_cloud.test.js
```

推送 `main` 分支后，GitHub Actions（[`.github/workflows/publish-r1-media.yml`](.github/workflows/publish-r1-media.yml)）会自动运行 `npm test`，通过后构建并推送镜像及离线包：

```text
ghcr.io/suxinwl/fx-r1-media-server:3.0.0
ghcr.io/suxinwl/fx-r1-media-server:latest
```

---

## 七、安全与仓库边界说明

- **严禁提交私密信息**：`.env`、`files/r1_key`、`files/admin_secret`、`files/my_*.json` 以及本地服务器凭据文件均已被 [`.gitignore`](.gitignore) 排除，切勿强制 `git add -f`。
- **零侵入上游项目**：本仓库的云端媒体服务通过标准 HTTP API 对接小柒音乐，不修改 `XiaoQi_Music` 或 `Gosuxinwl` 任何源码。
- **离线配网隔离**：`tools/R1ConfigWifi` 仅在连接 R1 设备热点时由本地浏览器打开，请勿托管至公网 HTTPS 站点。
