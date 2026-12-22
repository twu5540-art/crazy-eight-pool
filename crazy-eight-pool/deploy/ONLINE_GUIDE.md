# 《疯癫中八台球》免费联机开服与部署指南

本游戏服务端采用 **单端口架构**（静态前端 + `/ws` WebSocket 权威同步 + `/health` 健康检查共用同一个端口），天然支持免备案、零成本好友开黑。

---

## 方案一：本机一键开服 + Cloudflare Quick Tunnel（推荐，0 元、无需注册账号、30 秒开黑）

适合「今晚拉朋友打两局」的场景：你本机开服，Cloudflare 免费生成一条 HTTPS/WSS 临时公网链接，好友点开即玩，关掉窗口即停服。

### 1. 首次安装 `cloudflared`（仅需一次）
在 Windows PowerShell 中执行：
```powershell
winget install --id Cloudflare.cloudflared -e
```

### 2. 构建并启动单端口权威服务
在 `crazy-eight-pool` 目录执行：
```powershell
npm.cmd run build
npm.cmd start
```
看到如下输出即启动成功：
```text
[crazy-eight-pool] Authoritative server listening on http://0.0.0.0:3000 (WS: /ws, Health: /health)
```
> 本机双标签页自测：直接用浏览器开两个标签页访问 `http://127.0.0.1:3000` 即可！

### 3. 开启临时公网链接
另开一个 PowerShell 窗口执行：
```powershell
cloudflared tunnel --url http://127.0.0.1:3000
```
终端会打印一条随机 `https://xxxx-xxxx.trycloudflare.com` 链接：
1. 你自己打开该链接 → 点「🌐 好友线上开房」→「✨ 立即创建房间」；
2. 点击「📋 复制邀请链接」（格式为 `https://xxxx.trycloudflare.com/?room=XXXXXX`）发给微信/QQ 好友；
3. 好友点开链接即可一键加入房间、双方点准备开打！

---

## 方案二：开发调试模式（热更新前端 + 联机后端）

开发改代码时开两个终端：
- 终端 1（权威联机服务端）：`cd crazy-eight-pool; npm.cmd run dev:server`
- 终端 2（Vite 热更新前端）：`cd crazy-eight-pool; npm.cmd run dev:client`

访问 `http://localhost:5173`，Vite 已自动把 `/ws` 与 `/health` 代理至 `127.0.0.1:3000`。

---

## 方案三：云端常驻部署（谷歌云 GCP / Render / Fly.io）

### 0. 谷歌云服务器（GCP Linux VM / Cloud Run）
详见专项部署文档：[GCP_GUIDE.md](./GCP_GUIDE.md)（含 Compute Engine 虚拟机 Docker / Node 一键起服、防火墙放行 `3000` 端口、以及 Cloud Run 强制单实例避坑命令）。

### A. Render（零信用卡免费 Web Service）
1. 将代码推到 GitHub 仓库；
2. 登录 [Render](https://render.com/) → `New +` → `Blueprint` → 指向仓库中的 `crazy-eight-pool/deploy/render.yaml`；
3. 等待 1 分钟自动构建完成后，即可永久使用 `https://crazy-eight-pool.onrender.com` 与好友开房。
> 注：Render 免费实例闲置 15 分钟会休眠，首次打开等待约 30 秒唤醒即可；对局期间服务端自带 25 秒 WebSocket 心跳不会休眠。

### B. Fly.io（全球低延迟 Docker 部署，默认香港 `hkg` 节点）
在 `crazy-eight-pool` 目录执行：
```powershell
fly launch --config deploy/fly.toml --dockerfile deploy/Dockerfile --no-deploy
fly deploy --config deploy/fly.toml --dockerfile deploy/Dockerfile
```
（内置 `auto_stop_machines = "stop"`，无人游玩时自动休眠省额度。）

---

## 常见排错
- **提示「无法连接到联机服务」**：确认已经运行 `npm.cmd start`（或开发态运行了 `npm.cmd run dev:server`），且访问 `http://127.0.0.1:3000/health` 返回 `{"ok":true,...}`。
- **好友误刷新页面（F5）**：无需重开！房间与重连凭证保存在各标签页 `sessionStorage` 中，刷新后 120 秒内会自动重连并无缝恢复完整手牌、暗谋与桌面状态。
