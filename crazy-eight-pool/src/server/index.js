// Single-Port Production + Dev Authoritative Server (HTTP Static Hosting + /health + /ws WebSocket)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createRoomManager } from './room-manager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DIST_DIR = path.resolve(__dirname, '../../dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function createAppServer(options = {}) {
  const {
    distDir = DEFAULT_DIST_DIR,
    heartbeatIntervalMs = 25_000,
    roomManagerOptions = {},
  } = options;

  const startedAt = Date.now();
  const roomManager = createRoomManager(roomManagerOptions);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  const resolvedDist = path.resolve(distDir);

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);

    if (pathname === '/health') {
      const stats = roomManager.getStats();
      const body = JSON.stringify({
        ok: true,
        service: 'crazy-eight-pool',
        rooms: stats.rooms,
        connections: wss.clients.size,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    // Serve static files from Vite production dist/
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let filePath = path.resolve(resolvedDist, relPath);

    // Prevent path traversal outside distDir
    if (!filePath.startsWith(resolvedDist)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback to dist/index.html
      const fallback = path.join(resolvedDist, 'index.html');
      if (fs.existsSync(fallback)) {
        filePath = fallback;
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<h1>Crazy Eight Pool Server Running</h1>' +
          '<p>WebSocket endpoint is ready at <code>/ws</code> and health check at <code>/health</code>.</p>' +
          '<p>Run <code>npm.cmd run build</code> to serve the production client here, or open Vite dev server on port 5173.</p>'
        );
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isHashedAsset = pathname.startsWith('/assets/');
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });

  server.on('upgrade', (request, socket, head) => {
    const urlObj = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (urlObj.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws.on('message', (data) => {
      ws.isAlive = true;
      roomManager.handleMessage(ws, data);
    });
    ws.on('close', () => {
      roomManager.handleDisconnect(ws);
    });
    ws.on('error', () => {
      // Handled cleanly on subsequent close event
    });
  });

  // RFC6455 ping/pong keep-alive (prevents Cloudflare Tunnel / Render / Fly.io idle drops)
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, heartbeatIntervalMs);
  if (heartbeatTimer.unref) heartbeatTimer.unref();

  return {
    server,
    wss,
    roomManager,
    listen(port = Number(process.env.PORT) || 3000, host = process.env.HOST || '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          const addr = server.address();
          resolve(addr);
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        clearInterval(heartbeatTimer);
        roomManager.shutdown();
        for (const ws of wss.clients) {
          try { ws.terminate(); } catch {}
        }
        wss.close(() => {
          server.close(() => resolve());
        });
      });
    },
  };
}

// Run directly when executed as `node src/server/index.js`
const normPath = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isDirectMain = process.argv[1] && normPath(process.argv[1]) === normPath(__filename);
if (isDirectMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const app = createAppServer();
  app.listen(port, host).then(() => {
    console.log(`[crazy-eight-pool] Authoritative server listening on http://${host}:${port} (WS: /ws, Health: /health)`);
  });

  const gracefulExit = () => {
    app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);
}
