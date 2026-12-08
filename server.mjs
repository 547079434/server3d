import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { COLLECTIONS, HttpError, object, openWorkspace } from './lib/workspace.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const staticFiles = new Map([
  ['/', 'server.html'], ['/server.html', 'server.html'], ['/styles.css', 'styles.css'],
]);
const staticDirectories = new Map([
  ['/css/', 'css'], ['/js/', 'js'],
  ['/vendor/three/build/', 'node_modules/three/build'],
  ['/vendor/three/addons/', 'node_modules/three/examples/jsm'],
  ['/vendor/three/src/', 'node_modules/three/src'],
]);
const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'],
  ['.json', 'application/json; charset=utf-8'], ['.bin', 'application/octet-stream'],
  ['.wasm', 'application/wasm'],
  ['.txt', 'text/plain; charset=utf-8'], ['.ico', 'image/x-icon'],
]);
const maxBodyBytes = 64 * 1024;

function json(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

async function readBody(request) {
  if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, '请求内容必须是 application/json。');
  }
  // Continue draining an oversized request without retaining its contents.
  const contents = await new Promise((accept, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size <= maxBodyBytes) chunks.push(chunk);
      else reject(new HttpError(413, '请求内容超过大小限制。'));
    });
    request.once('end', () => accept(Buffer.concat(chunks).toString('utf8')));
    request.once('error', reject);
    request.once('aborted', () => reject(new HttpError(400, '请求在传输过程中关闭。')));
  });
  let value;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new HttpError(400, '无法解析 JSON 请求。');
  }
  return object(value, '请求内容');
}

function tokenDigest(token) {
  return createHash('sha256').update(token).digest();
}

function validWriteOrigin(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    const parsed = new URL(origin);
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.host.toLowerCase() === request.headers.host?.toLowerCase();
  } catch {
    return false;
  }
}

async function routeApi(request, response, path, workspace, telemetryDigest) {
  const method = request.method;
  if (path === '/api/workspace' && method === 'GET') return json(response, 200, workspace.read());
  if (path === '/api/telemetry' && method === 'POST') {
    if (!telemetryDigest) throw new HttpError(503, '服务端未配置遥测令牌。');
    const match = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '');
    if (!match || !timingSafeEqual(tokenDigest(match[1]), telemetryDigest)) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, '遥测令牌无效。');
    }
    return json(response, 201, await workspace.ingest(await readBody(request)));
  }

  if (method !== 'GET' && !validWriteOrigin(request)) {
    throw new HttpError(403, '请在当前站点内修改配置。');
  }
  const [, , collection, id, ...extra] = path.split('/');
  if (extra.length === 0 && collection === 'alerts' && id && method === 'PATCH') {
    return json(response, 200, await workspace.acknowledge(id, await readBody(request)));
  }
  if (extra.length === 0 && COLLECTIONS.includes(collection)) {
    if (!id && method === 'POST') return json(response, 201, await workspace.upsert(collection, undefined, await readBody(request)));
    if (id && method === 'PATCH') return json(response, 200, await workspace.upsert(collection, id, await readBody(request)));
    if (id && method === 'DELETE') {
      await workspace.remove(collection, id);
      response.writeHead(204, { 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
  }
  throw new HttpError(404, '接口不存在。');
}

async function staticPath(path) {
  if (staticFiles.has(path)) return realpath(join(root, staticFiles.get(path)));
  const entry = [...staticDirectories].find(([prefix]) => path.startsWith(prefix));
  if (!entry) throw new HttpError(404, '文件不存在。');
  const [prefix, directory] = entry;
  const parts = path.slice(prefix.length).split('/');
  if (parts.some(part => !part || part.startsWith('.') || /[:\\]/u.test(part))) throw new HttpError(404, '文件不存在。');
  const base = await realpath(join(root, directory));
  const file = await realpath(join(base, ...parts));
  if (!file.startsWith(`${base}${sep}`)) throw new HttpError(404, '文件不存在。');
  return file;
}

async function serveStatic(request, response, path, dataPath) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, '仅支持读取静态文件。');
  let file;
  let info;
  try {
    file = await staticPath(path);
    const sameFile = process.platform === 'win32' ? file.toLowerCase() === dataPath.toLowerCase() : file === dataPath;
    if (sameFile) throw new HttpError(404, '文件不存在。');
    info = await stat(file);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ERR_INVALID_ARG_VALUE'].includes(error.code)) throw new HttpError(404, '文件不存在。');
    throw error;
  }
  const contentType = mimeTypes.get(extname(file));
  if (!info.isFile() || !contentType) throw new HttpError(404, '文件不存在。');

  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': info.size,
    'Cache-Control': path.startsWith('/vendor/three/') ? 'public, max-age=3600' : 'no-cache',
  });
  if (request.method === 'HEAD') response.end();
  else await pipeline(createReadStream(file), response);
}

export async function createApp({
  dataFile = join(root, 'data', 'workspace.json'),
  seedDemo = true,
  telemetryToken = '',
  monitoringIntervalMs = 10_000,
  staleAfterMs = 60_000,
} = {}) {
  const telemetryDigest = telemetryToken ? tokenDigest(telemetryToken) : undefined;
  const dataPath = resolve(dataFile);
  const workspace = await openWorkspace(dataPath, {
    seedDemo, monitoringIntervalMs, staleAfterMs, telemetryEnabled: Boolean(telemetryDigest),
  });
  const realDataPath = await realpath(dataPath);

  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      let path;
      try {
        path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      } catch {
        throw new HttpError(400, '请求路径不合法。');
      }
      if (path.startsWith('/api/')) await routeApi(request, response, path, workspace, telemetryDigest);
      else await serveStatic(request, response, path, realDataPath);
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error instanceof HttpError) json(response, error.status, { error: error.message });
      else {
        console.error(error);
        json(response, 500, { error: '服务暂时无法处理该请求。' });
      }
    }
  });
  let collecting;
  const timer = setInterval(() => {
    collecting ??= workspace.collect().catch(error => console.error('监控采样保存失败。', error))
      .finally(() => { collecting = undefined; });
  }, monitoringIntervalMs);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  server.waitForWrites = workspace.settled;
  return server;
}

function envInteger(name, fallback, min, max) {
  if (process.env[name] === undefined) return fallback;
  const value = Number(process.env[name]);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须是 ${min} 至 ${max} 之间的整数。`);
  }
  return value;
}

async function main() {
  const host = process.env.HOST || '127.0.0.1';
  const port = envInteger('PORT', 8080, 0, 65535);
  const server = await createApp({
    dataFile: process.env.DATA_FILE || undefined,
    seedDemo: process.env.SEED_DEMO !== '0',
    telemetryToken: process.env.TELEMETRY_TOKEN,
    monitoringIntervalMs: envInteger('MONITOR_INTERVAL_MS', 10_000, 1_000, 3_600_000),
    staleAfterMs: envInteger('TELEMETRY_STALE_MS', 60_000, 1_000, 86_400_000),
  });
  server.on('error', error => {
    console.error(error);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const address = server.address();
    const addressHost = address.family === 'IPv6' ? `[${address.address}]` : address.address;
    console.log(`server3d http://${addressHost}:${address.port}`);
  });
  const stop = () => server.close(() => server.waitForWrites());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
