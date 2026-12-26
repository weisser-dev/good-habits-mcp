// The command line on a computer: works on the local files, or on a shared
// server once "good-habits connect --url" has saved its address.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as engine from './engine.js';

const TIMEOUT = 4_000;

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${file}: ${error.message}`);
  }
}

export async function saveRemote(store, remote) {
  await fs.mkdir(store.dir, { recursive: true, mode: 0o700 });
  await fs.writeFile(store.file('remote.json'), JSON.stringify(remote, null, 2), { mode: 0o600 });
}

export const loadRemote = (store) => readJson(store.file('remote.json'));

export function remoteBackend({ url, key }) {
  const call = async (method, route, body) => {
    const response = await fetch(`${url}/api/${route}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  };
  return {
    url,
    status: () => call('GET', 'status'),
    complete: (id) => call('POST', `quests/${encodeURIComponent(id)}/complete`, {}),
    skip: (input) => call('POST', 'skip', input),
    usage: (report) => call('POST', 'usage', report),
  };
}

export function localBackend(store, url) {
  return {
    url,
    status: () => store.transact(engine.getStatus),
    complete: (id) => store.transact((config, state, now) => engine.completeQuest(config, state, now, id, { via: 'cli' })),
    skip: (input) => store.transact((config, state, now) => engine.forceSkip(state, now, input)),
    usage: (report) => store.transact((config, state, now) => engine.reportUsage(config, state, now, report)),
  };
}

// -------------------------------------------------------------- real usage

/** Claude Code passes its plan limits to the status line command. */
export function claudeUsage({ rate_limits: limits } = {}) {
  const windows = [['five_hour', 300], ['seven_day', 10_080]]
    .filter(([name]) => Number.isFinite(limits?.[name]?.used_percentage) && Number.isFinite(limits[name].resets_at))
    .map(([name, minutes]) => ({ minutes, usedPercent: limits[name].used_percentage, resetsAt: limits[name].resets_at * 1000 }));
  return windows.length ? { agent: 'Claude Code', windows } : null;
}

/** Codex writes its plan limits into its session files. Only these numbers are read from them. */
export async function codexUsage(home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) {
  const root = path.join(home, 'sessions');
  const names = await fs.readdir(root, { recursive: true }).catch(() => []);
  // The path contains the start time, so the last names are the latest sessions.
  const recent = names.filter((name) => name.endsWith('.jsonl')).sort().slice(-20);
  const files = await Promise.all(recent.map(async (name) => {
    const file = path.join(root, name);
    return { file, changed: (await fs.stat(file)).mtimeMs };
  }));
  for (const { file } of files.sort((a, b) => b.changed - a.changed)) {
    const lines = (await fs.readFile(file, 'utf8')).split('\n').filter((line) => line.includes('"rate_limits"'));
    for (const line of lines.reverse()) {
      const report = parseCodexLine(line);
      if (report) return report;
    }
  }
  return null;
}

function parseCodexLine(line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null; // the last line may be half written
  }
  const limits = entry.payload?.rate_limits;
  if (!limits || (limits.limit_id ?? 'codex') !== 'codex') return null;
  const windows = [limits.primary, limits.secondary]
    .filter((w) => Number.isFinite(w?.used_percent) && Number.isFinite(w.window_minutes) && Number.isFinite(w.resets_at))
    .map((w) => ({ minutes: w.window_minutes, usedPercent: w.used_percent, resetsAt: w.resets_at * 1000 }));
  return windows.length ? { agent: 'Codex', at: Date.parse(entry.timestamp), windows } : null;
}
