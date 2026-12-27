'use strict';
// Local HTTP server for the OBS Browser Source overlay:
//   /overlay        overlay page (transparent background)
//   /events         Server-Sent Events with the now-playing state
//   /cover/:id      cover art image of a track
// The server only listens on 127.0.0.1.
const http = require('http');
const fs = require('fs');
const path = require('path');

const OVERLAY_DIR = path.join(__dirname, '..', 'overlay');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function createOverlayServer({ getState, getCover }) {
  const clients = new Set();
  let heartbeat = null;

  function sendState(res) {
    let payload;
    try {
      payload = JSON.stringify(getState());
    } catch {
      return;
    }
    res.write(`event: state\ndata: ${payload}\n\n`);
  }

  function serveFile(res, name) {
    const file = path.join(OVERLAY_DIR, name);
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  }

  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method not allowed');
      return;
    }

    if (pathname === '/' || pathname === '/overlay' || pathname === '/overlay/' || pathname === '/overlay.html') {
      serveFile(res, 'overlay.html');
      return;
    }
    if (pathname === '/overlay.css' || pathname === '/overlay.js') {
      serveFile(res, pathname.slice(1));
      return;
    }
    if (pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write('retry: 1500\n\n');
      clients.add(res);
      sendState(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (pathname.startsWith('/cover/')) {
      const id = pathname.slice('/cover/'.length);
      let pic = null;
      try {
        pic = getCover(id);
      } catch {
        pic = null;
      }
      if (!pic || !pic.data) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('No cover');
        return;
      }
      res.writeHead(200, {
        'Content-Type': pic.mime || 'image/jpeg',
        'Content-Length': pic.data.length,
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : pic.data);
      return;
    }
    if (pathname === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(getState()));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });

  function listen(preferredPort) {
    return new Promise((resolve, reject) => {
      const start = Number(preferredPort) || 47800;
      let port = start;
      let tries = 0;

      const attempt = () => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          if (err.code === 'EADDRINUSE' && tries < 30) {
            tries++;
            port++;
            attempt();
          } else {
            reject(err);
          }
        };
        const onListening = () => {
          server.removeListener('error', onError);
          clearInterval(heartbeat);
          heartbeat = setInterval(() => {
            for (const c of clients) {
              try { c.write(': ping\n\n'); } catch { clients.delete(c); }
            }
          }, 15000);
          if (heartbeat.unref) heartbeat.unref();
          resolve(port);
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
      };
      attempt();
    });
  }

  function broadcast(state) {
    if (!clients.size) return;
    let payload;
    try {
      payload = `event: state\ndata: ${JSON.stringify(state)}\n\n`;
    } catch {
      return;
    }
    for (const c of clients) {
      try { c.write(payload); } catch { clients.delete(c); }
    }
  }

  function close() {
    clearInterval(heartbeat);
    for (const c of clients) {
      try { c.end(); } catch { /* ignore */ }
    }
    clients.clear();
    try { server.close(); } catch { /* ignore */ }
  }

  return { listen, broadcast, close };
}

module.exports = { createOverlayServer };
