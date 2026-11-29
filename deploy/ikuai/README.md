# iKuai 部署包（已归档 · 推荐迁移至云端部署）

> **注意（v2.0.0 起）**：媒体服务端已全面切换至云端 **小柒音乐（`XiaoQi_Music`）**，不再依赖爱快 Docker 或 `lxserver` 容器。
> 请直接使用全新的云端部署方案：[`deploy/cloud/README.md`](../cloud/README.md)（适配 20M 主机 `xq.fz86.cn` 与 5M 备机 `xq.suxinwl.com`）。

此目录中的 `docker-compose.yml` 仅作为历史 v1.2.3 爱快局域网方案归档保留；如果你未来仍有家中本地 NAS `/music` 或 `/audiobook` 硬盘文件需求，可单独运行 `ghcr.io/suxinwl/fx-r1-media-server:2.0.0`（去掉 `lxserver` 服务，将上游地址 `XQ_PRIMARY_BASE` 指向 `https://xq.fz86.cn/plugins/suxin-music` 即可）。
