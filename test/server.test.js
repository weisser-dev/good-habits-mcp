import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Store } from '../src/store.js';
import { startWeb } from '../src/web.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = promisify(execFile);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const config = {
  subscriptions: [{ name: 'Claude Max', agents: ['Claude Code'], allowance: 2, resetHours: 24 }],
  quests: [{ name: 'Walk', timesPerWeek: 7 }, { name: 'Gym', timesPerWeek: 7, proof: 'photo' }],
  settings: { quietHours: { start: '00:00', end: '00:00' } },
};

let root;
let dir;
let store;
let web;
let base;

before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'good-habits-')); });
after(async () => { web?.close(); web?.closeAllConnections(); await fs.rm(root, { recursive: true, force: true }); });
beforeEach(async () => {
  web?.close();
  web?.closeAllConnections();
  dir = await fs.mkdtemp(path.join(root, 'home-'));
  store = new Store({ dir });
  web = await startWeb(store, { host: '127.0.0.1', port: 0 });
  base = `http://localhost:${web.address().port}`;
  assert.equal((await send('PUT', '/api/config', config)).status, 200);
});

const send = (method, url, body, headers = {}) => fetch(base + url, {
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body), redirect: 'manual',
});

/** fetch() cannot forge the Host header, so use the raw client. */
const raw = (url, headers, method = 'GET') => new Promise((resolve, reject) => {
  http.request(base.replace('localhost', '127.0.0.1') + url, { method, headers }, (res) => {
    res.resume();
    res.on('end', () => resolve(res));
  }).on('error', reject).end();
});

const cli = (...args) => run(process.execPath, [CLI, ...args], { env: { ...process.env, GOOD_HABITS_HOME: dir } });
const payload = (result) => JSON.parse(result.content[0].text);

test('pages and API answer on this machine', async () => {
  for (const url of ['/', '/setup', '/app.js', '/setup.js', '/style.css', '/icon.svg', '/api/status', '/health']) {
    assert.equal((await send('GET', url)).status, 200, url);
  }
  assert.equal((await send('GET', '/package.json')).status, 404);
  assert.equal((await send('GET', '/constructor')).status, 404);
});

test('other hosts need the access key', async () => {
  const key = await store.accessKey();
  const foreign = { Host: 'habits.lan:4664' };
  assert.equal((await raw('/api/status', foreign)).statusCode, 401);
  assert.equal((await raw('/api/status', { 'X-Forwarded-For': '10.0.0.9' })).statusCode, 401);
  assert.equal((await raw('/?key=wrong', foreign)).statusCode, 401);
  const login = await raw(`/?key=${key}`, foreign);
  assert.equal(login.statusCode, 302);
  assert.equal(login.headers.location, '/');
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
  assert.equal((await raw('/api/status', { ...foreign, Cookie: login.headers['set-cookie'][0].split(';')[0] })).statusCode, 200);
  assert.equal((await raw('/api/status', { ...foreign, Authorization: `Bearer ${key}` })).statusCode, 200);
  assert.equal((await raw(`//evil.example/?key=${key}`, foreign)).headers.location, '/');
});

test('other websites cannot press the buttons', async () => {
  assert.equal((await send('POST', '/api/skip', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await send('POST', '/mcp', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await send('POST', '/api/skip', {}, { Origin: base })).status, 200);
});

test('photo proof: upload, view, reject fakes and duplicates', async () => {
  const upload = (body) => fetch(`${base}/api/quests/gym/proof`, { method: 'POST', body });
  assert.equal((await (await send('POST', '/api/quests/gym/complete')).json()).status, 'proof_required');
  assert.equal((await upload('<svg onload=alert(1)>')).status, 415);
  assert.equal((await upload(Buffer.concat([JPEG, Buffer.alloc(13 * 1024 * 1024)])).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await (await upload(JPEG)).json()).status, 'completed');

  const { recent } = await (await send('GET', '/api/status')).json();
  const photo = await fetch(`${base}/proofs/${recent[0].photo}`);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), JPEG);

  await send('POST', `/api/completions/${recent[0].id}/undo`);
  assert.deepEqual(await fs.readdir(path.join(dir, 'proofs')), []);
});

test('old photos are deleted', async () => {
  await fetch(`${base}/api/quests/gym/proof`, { method: 'POST', body: JPEG });
  assert.equal((await fs.readdir(path.join(dir, 'proofs'))).length, 1);
  await new Store({ dir, now: () => Date.now() + 31 * 86_400_000 }).transact(() => {});
  assert.deepEqual(await fs.readdir(path.join(dir, 'proofs')), []);
});

test('setup requires a subscription and reports mistakes', async () => {
  const none = await send('PUT', '/api/config', { ...config, subscriptions: [] });
  assert.equal(none.status, 400);
  assert.match((await none.json()).error, /subscription/);
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: '{' })).status, 400);
});

test('parallel sessions share one state without losing updates', async () => {
  await send('PUT', '/api/config', { ...config, subscriptions: [{ name: 'Big', allowance: 100 }] });
  const worker = `
    import { Store } from ${JSON.stringify(new URL('../src/store.js', import.meta.url).href)};
    import { startTask } from ${JSON.stringify(new URL('../src/engine.js', import.meta.url).href)};
    const store = new Store();
    for (let i = 0; i < 10; i += 1) await store.transact((c, s, now) => startTask(c, s, now, { title: process.pid + ':' + i, size: 'small' }));`;
  await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    spawn(process.execPath, ['--input-type=module', '-e', worker], { env: { ...process.env, GOOD_HABITS_HOME: dir }, stdio: 'inherit' })
      .on('exit', (code) => (code ? reject(new Error(`exit ${code}`)) : resolve()));
  })));
  const state = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(state.tasks.length, 40);
  assert.equal(state.windows.big.used, 40);
});

test('a broken state file is reported, not overwritten', async () => {
  await fs.writeFile(path.join(dir, 'state.json'), '{oops');
  await assert.rejects(store.transact(() => {}), /not valid JSON/);
  assert.equal(await fs.readFile(path.join(dir, 'state.json'), 'utf8'), '{oops');
});

test('two agents over stdio and HTTP: one question, shared tokens, quest, finish', async (t) => {
  const claude = new Client({ name: 'claude-code', version: '1' });
  const codex = new Client({ name: 'codex', version: '1' });
  t.after(() => Promise.all([claude.close(), codex.close()]));
  await claude.connect(new StdioClientTransport({
    command: process.execPath, args: [CLI, 'mcp', '--port', '0'], env: { ...process.env, GOOD_HABITS_HOME: dir },
  }));
  await codex.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));

  assert.match(claude.getInstructions(), /Never interrupt existing work/);
  assert.equal((await codex.listTools()).tools.length, 10);
  assert.equal((await claude.listPrompts()).prompts[0].name, 'setup');

  const task = payload(await claude.callTool({ name: 'start_task', arguments: { title: 'Build it', size: 'medium' } }));
  assert.equal(task.allowed, true);
  assert.equal(task.wallet.subscription, 'claude-max');
  assert.ok(task.ask);

  const refused = payload(await codex.callTool({ name: 'start_task', arguments: { title: 'More', agent: 'Codex', size: 'small' } }));
  assert.equal(refused.allowed, false);
  assert.match(refused.dashboard, /^http/);

  const proof = payload(await claude.callTool({ name: 'report_quest', arguments: { questId: 'gym', done: true } }));
  assert.match(proof.uploadPage, /\?proof=gym$/);
  const walk = payload(await claude.callTool({ name: 'report_quest', arguments: { questId: 'walk', done: true } }));
  assert.equal(walk.tokensEarned, 2);
  assert.equal(payload(await codex.callTool({ name: 'start_task', arguments: { title: 'More', agent: 'Codex', size: 'small' } })).allowed, true);
  assert.equal(payload(await claude.callTool({ name: 'finish_task', arguments: { taskId: task.taskId } })).status, 'finished');

  const error = await codex.callTool({ name: 'report_quest', arguments: { questId: 'nope', done: true } });
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /Known quests: walk, gym/);
});

test('configuration through MCP', async (t) => {
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  const call = async (name, args) => payload(await client.callTool({ name, arguments: args }));
  assert.equal((await call('save_quest', { id: 'walk', timesPerWeek: 5 })).quest.timesPerWeek, 5);
  assert.equal((await call('save_subscription', { name: 'Codex Plus', agents: ['Codex'], allowance: 1, resetHours: 5 })).status, 'created');
  assert.equal((await call('remove_subscription', { subscriptionId: 'codex-plus' })).status, 'removed');
  const { settings } = await call('update_settings', { maxQuestionsPerDay: 2, taskCosts: { large: 6 } });
  assert.deepEqual([settings.maxQuestionsPerDay, settings.taskCosts], [2, { small: 1, medium: 2, large: 6 }]);
});

test('the login cookie is limited to HTTPS behind an HTTPS address', async () => {
  const server = await startWeb(store, { host: '127.0.0.1', port: 0, publicUrl: 'https://habits.example' });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/?key=${await store.accessKey()}`, { redirect: 'manual' });
    assert.match(response.headers.get('set-cookie'), /; Secure$/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('real usage arrives through the API', async () => {
  const windows = [{ minutes: 300, usedPercent: 41.5, resetsAt: Date.now() + 3_600_000 }];
  assert.equal((await send('POST', '/api/usage', { agent: 'Claude Code', windows })).status, 200);
  assert.equal((await send('POST', '/api/usage', { agent: 'Claude Code', windows: [{}] })).status, 400);
  const { subscriptions } = await (await send('GET', '/api/status')).json();
  assert.equal(subscriptions[0].realUsage.windows[0].usedPercent, 41.5);
});

test('connect sets up both agents, twice without duplicates, and keeps their settings', async () => {
  const home = await fs.mkdtemp(path.join(root, 'user-'));
  const bin = path.join(home, 'bin');
  await fs.mkdir(path.join(home, '.claude'), { recursive: true });
  await fs.mkdir(path.join(home, '.codex'));
  await fs.mkdir(bin);
  await fs.writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'mine' }] }] } }));
  await fs.writeFile(path.join(home, '.codex', 'config.toml'), 'model = "x"\n\n[mcp_servers.other]\ncommand = "o"\n');
  await fs.writeFile(path.join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  await fs.writeFile(path.join(bin, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  const key = path.join(home, 'key');
  await fs.writeFile(key, await store.accessKey());
  const env = { HOME: home, PATH: `${bin}:${process.env.PATH}`, GOOD_HABITS_HOME: path.join(home, 'client') };
  const call = (args, input) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [CLI, ...args], { env }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin.end(input);
  });
  for (let i = 0; i < 2; i += 1) {
    assert.match(await call(['connect', '--url', base, '--key-file', key]), /Claude Code: MCP, skill.*\nCodex: MCP, skill/);
  }

  const settings = JSON.parse(await fs.readFile(path.join(home, '.claude', 'settings.json'), 'utf8'));
  assert.equal(settings.theme, 'dark');
  assert.deepEqual(settings.hooks.UserPromptSubmit.map((h) => h.hooks[0].command.slice(0, 4)), ['mine', 'echo']);
  const { stdout } = await run('sh', ['-c', settings.hooks.UserPromptSubmit[1].hooks[0].command]);
  assert.match(stdout, /call start_task before you begin/);
  const toml = await fs.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /^notify = \["good-habits", "usage"\]\nmodel = "x"\n\n\[mcp_servers\.other\]\ncommand = "o"\n\n\[mcp_servers\.good-habits\]\nurl = "http/);
  assert.equal(toml.match(/good-habits\]/g).length, 1);
  for (const skill of ['.claude/skills', '.agents/skills']) {
    assert.match(await fs.readFile(path.join(home, skill, 'good-habits', 'SKILL.md'), 'utf8'), /^---\nname: good-habits\n/);
  }

  // The command line now talks to the shared server, and usage reports arrive there.
  const day = path.join(home, '.codex', 'sessions', '2027', '01', '01');
  await fs.mkdir(day, { recursive: true });
  const reset = Math.round(Date.now() / 1000) + 3600;
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    payload: { rate_limits: { limit_id: 'codex', primary: { used_percent: 13, window_minutes: 300, resets_at: reset }, secondary: null } },
  });
  await fs.writeFile(path.join(day, 'rollout.jsonl'), `${line}\n{"rate_limits": half`);
  await send('PUT', '/api/config', { ...config, subscriptions: [...config.subscriptions, { name: 'Codex Plus', agents: ['Codex'] }] });
  await call(['usage']);
  const bar = await call(['statusline'], JSON.stringify({ rate_limits: { five_hour: { used_percentage: 42.3, resets_at: reset } } }));
  assert.equal(bar, 'Quest tokens 2 · 5h 42%\n');
  assert.equal(await call(['statusline'], '{}'), 'Quest tokens 2 · 5h 42%\n');
  assert.match(await call(['status']), /real usage 5h 42%[\s\S]*real usage 5h 13%/);
});

test('command line', async () => {
  await assert.rejects(cli('init', '--yes'), /--plan/);
  await cli('init', '--yes', '--preset', 'new-year', '--plan', 'claude-max,codex-plus');
  assert.match((await cli('status')).stdout, /Claude Max[\s\S]*walk/);
  assert.match((await cli('done', 'walk')).stdout, /\+2 tokens/);
  assert.match((await cli('skip', '--hours', '2')).stdout, /Skipping until/);
  assert.match((await cli('link')).stdout, /only listens on this machine/);
  await store.transact((c) => { c.web.publicUrl = 'https://habits.example'; });
  assert.match((await cli('link')).stdout, /https:\/\/habits\.example\/\?key=/);
  await assert.rejects(cli('dance'), /Unknown command/);
});
