// Lightweight web view, JSON API and MCP-over-HTTP endpoint on one port.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as engine from './engine.js';
import { createMcpServer } from './mcp.js';
import { PLANS } from './presets.js';
import { VERSION } from './version.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const PAGES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/setup': ['setup.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/setup.js': ['setup.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const MAX_PHOTO = 12 * 1024 * 1024;
const MAX_JSON = 256 * 1024;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sameSecret(a, b) {
  const digest = (value) => createHash('sha256').update(String(value)).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** Requests from this machine are trusted; the Host check stops DNS rebinding. */
function isLocal(req) {
  const hostname = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
  return LOOPBACK_PEERS.has(req.socket.remoteAddress) && LOOPBACK_HOSTS.has(hostname)
    && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
}

function isCrossSite(req) {
  const { origin, host } = req.headers;
  if (!origin) return req.headers['sec-fetch-site'] === 'cross-site';
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'The upload is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const body = await readBody(req, MAX_JSON);
  if (!body.length) return {};
  let value;
  try {
    value = JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object');
  return value;
}

/** Trusts the bytes, not the file name or the Content-Type header. */
export function imageType(bytes) {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return ['jpg', 'image/jpeg'];
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return ['png', 'image/png'];
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return ['webp', 'image/webp'];
  if (bytes.toString('latin1', 4, 8) === 'ftyp' && /^(hei|mif|msf)/.test(bytes.toString('latin1', 8, 12))) return ['heic', 'image/heic'];
  return null;
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function saveProof(store, questId, req) {
  const bytes = await readBody(req, MAX_PHOTO);
  const type = imageType(bytes);
  if (!type) throw new HttpError(415, 'Please upload a JPEG, PNG, WebP or HEIC photo');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return store.transact(async (config, state, now) => {
    const file = `${randomUUID()}.${type[0]}`;
    const result = engine.completeQuest(config, state, now, questId, { via: 'web', proof: { file, sha256 } });
    if (result.status === 'completed') await fs.writeFile(path.join(store.proofDir, file), bytes, { mode: 0o600 });
    return result;
  });
}

async function api(store, req, route) {
  const { method } = req;
  const [resource, id, action] = route;

  if (method === 'GET' && resource === 'status') {
    return store.transact((config, state, now) => ({
      ...engine.getStatus(config, state, now),
      recent: state.completions.filter((c) => !c.undone).slice(-10).reverse()
        .map(({ id: completionId, name, at, tokens, proof }) => ({ id: completionId, name, at, tokens, photo: proof?.file ?? null })),
    }));
  }
  if (method === 'GET' && resource === 'config') {
    return store.transact(({ subscriptions, quests, settings }) => ({ subscriptions, quests, settings, plans: PLANS }));
  }
  if (method === 'PUT' && resource === 'config') {
    const input = await readJson(req);
    return store.transact((config) => {
      const { subscriptions, quests, settings } = input;
      const next = engine.normalizeConfig({ subscriptions, quests, settings, web: config.web });
      if (!engine.isSetUp(next)) throw new engine.RuleError('Add at least one AI subscription and one quest');
      Object.assign(config, next);
      return { status: 'saved' };
    });
  }
  if (method === 'POST' && resource === 'quests' && action === 'complete') {
    return store.transact((config, state, now) => engine.completeQuest(config, state, now, id));
  }
  if (method === 'POST' && resource === 'quests' && action === 'proof') return saveProof(store, id, req);
  if (method === 'POST' && resource === 'completions' && action === 'undo') {
    return store.transact((config, state) => engine.undoCompletion(state, id));
  }
  if (method === 'POST' && resource === 'usage') {
    const report = await readJson(req);
    return store.transact((config, state, now) => engine.reportUsage(config, state, now, report));
  }
  if (method === 'POST' && resource === 'skip') {
    const input = await readJson(req);
    return store.transact((config, state, now) => engine.forceSkip(state, now, input));
  }
  if (method === 'DELETE' && resource === 'skip') return store.transact((config, state) => engine.cancelSkip(state));
  throw new HttpError(404, 'Not found');
}

async function handleMcp(store, req, res) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST' });
    res.end();
    return;
  }
  const body = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8') || 'null');
  const server = createMcpServer(store);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => server.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

async function handle(store, { accessKey, secureCookie }, req, res) {
  const url = new URL(req.url, 'http://internal');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

  if (url.pathname === '/health') return sendJson(res, 200, { status: 'ok', name: 'good-habits', version: VERSION });

  if (url.searchParams.has('key') && req.method === 'GET' && sameSecret(url.searchParams.get('key'), accessKey)) {
    url.searchParams.delete('key');
    res.writeHead(302, {
      'Set-Cookie': `good_habits_key=${accessKey}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secureCookie ? '; Secure' : ''}`,
      // Single leading slash, so "//evil.example" cannot turn this into an open redirect.
      Location: `/${url.pathname.replace(/^\/+/, '')}${url.search}`,
    });
    return res.end();
  }
  if (!isLocal(req)) {
    const cookie = /(?:^|;\s*)good_habits_key=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!sameSecret(bearer ?? cookie ?? '', accessKey)) {
      throw new HttpError(401, 'Open the link printed by "good-habits link" on this device first');
    }
  }
  if (req.method !== 'GET' && isCrossSite(req)) throw new HttpError(403, 'Cross-site requests are not allowed');

  if (url.pathname === '/mcp') return handleMcp(store, req, res);
  if (url.pathname.startsWith('/api/')) {
    return sendJson(res, 200, await api(store, req, url.pathname.slice(5).split('/').map(decodeURIComponent)));
  }
  if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
  const proof = /^\/proofs\/([0-9a-f-]{36}\.(?:jpg|png|webp|heic))$/.exec(url.pathname);
  if (proof) {
    const bytes = await fs.readFile(path.join(store.proofDir, proof[1])).catch(() => { throw new HttpError(404, 'Not found'); });
    res.writeHead(200, { 'Content-Type': imageType(bytes)?.[1] ?? 'application/octet-stream' });
    return res.end(bytes);
  }
  const page = Object.hasOwn(PAGES, url.pathname) && PAGES[url.pathname];
  if (!page) throw new HttpError(404, 'Not found');
  const content = await fs.readFile(path.join(PUBLIC, page[0]));
  res.writeHead(200, { 'Content-Type': page[1] });
  res.end(content);
}

/** Resolves with the listening server; rejects with EADDRINUSE if the port is taken. */
export async function startWeb(store, { host, port, publicUrl = '' }) {
  const auth = { accessKey: await store.accessKey(), secureCookie: publicUrl.startsWith('https:') };
  const server = http.createServer((req, res) => {
    handle(store, auth, req, res).catch((error) => {
      const status = error.status ?? (error instanceof engine.RuleError ? 400 : error instanceof SyntaxError || error instanceof URIError ? 400 : 500);
      if (status === 500) console.error(error);
      if (res.headersSent) return res.destroy();
      if (status === 413) res.setHeader('Connection', 'close');
      sendJson(res, status, { error: status === 500 ? 'Something went wrong; see the server log' : error.message });
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return server;
}
