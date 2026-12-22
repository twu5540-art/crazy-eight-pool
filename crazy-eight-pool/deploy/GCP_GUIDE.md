# 《疯癫中八台球》谷歌云服务器（GCP Linux VM）一键部署指南

本游戏服务端采用 **单端口轻量 Node.js + WebSocket 架构**（前端静态页 + `/ws` 联机同步 + `/health` 探活共用 1 个端口，空闲内存 < 60MB、CPU ≈ 0%），并且联机物理已升级为 **服务端瞬间预演录像带（Replay Tape）**，哪怕跨国高延迟也能丝滑 60–144 FPS 零瞬移开黑。

---

## 方案一：GCP Compute Engine Linux 虚拟机（推荐，最稳零冷启动）

### 第 1 步：在 GCP 控制台开放 `3000` 端口防火墙（只需配置一次）
1. 打开 Google Cloud Console → **VPC 网络 → 防火墙（Firewall）** → **创建防火墙规则**；
2. 名称填 `allow-crazy-eight-pool`，流量方向选 **入站（Ingress）**，目标选 **网络中的所有实例**（或给你的 VM 打标签）；
3. 来源 IPv4 范围填 `0.0.0.0/0`；
4. 协议和端口勾选 **TCP**，填 `3000` → 点击 **创建**。

> 若后续挂域名配 HTTPS（见第 3 步），顺手开放 TCP `80` 和 `443` 即可。

---

### 第 2 步：SSH 登录你的 Linux VM，拉代码并启动服务（二选一）

#### 方式 A：Docker 一键启动（最省心，不用配 Node 版本）
```bash
git clone <你的GitHub仓库地址>.git
cd games/crazy-eight-pool
docker build -f deploy/Dockerfile -t crazy-eight-pool .
docker run -d --name crazy-eight-pool --restart=always -p 3000:3000 crazy-eight-pool
```

#### 方式 B：直接用 Node.js 启动（适合未装 Docker 的机器，需 Node >= 20）
```bash
git clone <你的GitHub仓库地址>.git
cd games/crazy-eight-pool
npm ci
npm run build
# 后台常驻运行（装了 pm2 推荐用 pm2；没装可直接 nohup）
nohup env HOST=0.0.0.0 PORT=3000 node src/server/index.js > server.log 2>&1 &
```

### 验证启动成功
```bash
curl http://127.0.0.1:3000/health
# 返回 {"ok":true,"service":"crazy-eight-pool",...} 即成功！
```
现在直接把 **`http://<你的GCP公网IP>:3000`** 发给好友，点开浏览器就能直接建房开黑！

---

### 第 3 步（可选）：更新代码 / 配置域名 HTTPS
- **拉取新版本热更新**（Docker 方式）：
  ```bash
  cd games && git pull
  cd crazy-eight-pool
  docker build -f deploy/Dockerfile -t crazy-eight-pool .
  docker rm -f crazy-eight-pool
  docker run -d --name crazy-eight-pool --restart=always -p 3000:3000 crazy-eight-pool
  ```
- **如果你有域名想要免费 HTTPS（自动 WSS）**：在 VM 上装一个 [Caddy](https://caddyserver.com/)，`/etc/caddy/Caddyfile` 只需写 3 行（Caddy 自动申请证书并原生代理 WebSocket）：
  ```caddy
  pool.你的域名.com {
      reverse_proxy 127.0.0.1:3000
  }
  ```

---

## 方案二：GCP Cloud Run 备选（无服务器自动 HTTPS）

> ⚠️ **重要避坑**：因为房间列表存在 Node 内存中，部署到 Cloud Run **必须强制单实例 `--max-instances=1`**，否则两位好友可能被分配到不同容器实例，导致加入房间提示「房间不存在」！

```bash
cd games/crazy-eight-pool
gcloud run deploy crazy-eight-pool \
  --source . \
  --region asia-east1 \
  --allow-unauthenticated \
  --session-affinity \
  --min-instances=1 \
  --max-instances=1
```
