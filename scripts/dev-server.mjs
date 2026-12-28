import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');
const port = Number(process.env.PORT || 4173);
const backendBaseUrl = String(process.env.BACKEND_URL || 'http://127.0.0.1:5000').replace(/\/+$/, '');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

async function readBodyBuffer(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

async function proxyApiRequest(req, res, targetPathAndQuery) {
  const targetUrl = `${backendBaseUrl}${targetPathAndQuery}`;
  const method = String(req.method || 'GET').toUpperCase();
  const headers = {};

  for (const key of ['accept', 'content-type', 'cookie', 'x-csrf-token', 'authorization']) {
    if (req.headers[key] !== undefined) {
      headers[key] = req.headers[key];
    }
  }
  headers['x-forwarded-host'] = req.headers.host || `127.0.0.1:${port}`;

  const body = ['GET', 'HEAD'].includes(method) ? undefined : await readBodyBuffer(req);

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body,
      redirect: 'manual',
    });

    const outHeaders = {};
    const setCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
    if (setCookies.length > 0) {
      outHeaders['Set-Cookie'] = setCookies;
    }
    const contentType = upstream.headers.get('content-type');
    if (contentType) outHeaders['Content-Type'] = contentType;
    const contentDisp = upstream.headers.get('content-disposition');
    if (contentDisp) outHeaders['Content-Disposition'] = contentDisp;
    outHeaders['Cache-Control'] = 'no-store';

    const buf = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, outHeaders);
    res.end(buf);
  } catch {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: false,
        error: {
          code: 'BACKEND_UNREACHABLE',
          message: `Local API backend at ${backendBaseUrl} is unreachable. Start backend with \`npm --prefix backend run dev\`.`,
        },
      }),
    );
  }
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  if (reqUrl.pathname === '/api' || reqUrl.pathname.startsWith('/api/')) {
    await proxyApiRequest(req, res, `${reqUrl.pathname}${reqUrl.search}`);
    return;
  }

  let relPath = decodeURIComponent(reqUrl.pathname);
  if (relPath === '/' || relPath === '/login' || relPath === '/dashboard') {
    relPath = '/index.html';
  }
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(distDir, safePath);

  if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[TransitOps] Serving dist/ at http://127.0.0.1:${port} (proxying /api/* -> ${backendBaseUrl})`);
});
