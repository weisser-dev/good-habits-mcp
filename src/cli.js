#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { claudeUsage, codexUsage, loadRemote, localBackend, remoteBackend, saveRemote } from './client.js';
import { connectAgents } from './connect.js';
import * as engine from './engine.js';
import { PLANS, PRESETS } from './presets.js';
import { baseUrl, Store } from './store.js';
import { VERSION } from './version.js';

const HELP = `good-habits ${VERSION} - Real Life Quests for you and your AI agents

  good-habits init [--preset balanced|new-year|household] [--plan ID,...] [--yes]
                                    choose AI plans, quests and photo proof
  good-habits serve [--host H] [--port P] [--public-url URL]
                                    web view + MCP over HTTP at /mcp
  good-habits mcp                   MCP over stdio, also opens the web view
  good-habits status                balance and quests of this week
  good-habits done <quest>          mark a quest as done
  good-habits skip [--hours N] [--reason TEXT]
                                    force skip: next task, or N hours
  good-habits link                  personal link for your phone
  good-habits connect [--url URL --key-file FILE]
                                    set up Claude Code and Codex on this computer:
                                    MCP server, skill and plan usage. With --url they
                                    use a shared server; "-" reads the key from stdin
  good-habits usage                 report the plan usage of Codex
  good-habits statusline            status line for Claude Code, reports its plan usage

Data lives in ~/.good-habits (change it with GOOD_HABITS_HOME).`;

const { values: options, positionals: [command = 'help', argument] } = parseArgs({
  allowPositionals: true,
  options: {
    preset: { type: 'string' },
    plan: { type: 'string' },
    yes: { type: 'boolean', short: 'y' },
    host: { type: 'string' },
    port: { type: 'string' },
    'public-url': { type: 'string' },
    hours: { type: 'string' },
    reason: { type: 'string' },
    url: { type: 'string' },
    'key-file': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

const store = new Store();

async function backend() {
  const remote = await loadRemote(store);
  return remote ? remoteBackend(remote) : localBackend(store, await store.transact(baseUrl));
}

async function init() {
  let presetName = options.preset ?? 'balanced';
  const interactive = !options.yes && process.stdin.isTTY;
  const prompt = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask = async (question, fallback) => (await prompt.question(`${question} [${fallback}] `)).trim() || String(fallback);

  if (prompt && !options.preset) {
    for (const [name, { description }] of Object.entries(PRESETS)) console.log(`  ${name.padEnd(10)} ${description}`);
    presetName = await ask('Which preset do you want to start from?', presetName);
  }
  if (!Object.hasOwn(PRESETS, presetName)) {
    prompt?.close();
    throw new engine.RuleError(`Unknown preset "${presetName}". Choose one of: ${Object.keys(PRESETS).join(', ')}`);
  }
  let planIds = options.plan;
  if (prompt && !planIds) {
    console.log('\nWhich AI subscriptions do you have?');
    for (const { id, name } of PLANS) console.log(`  ${id.padEnd(12)} ${name}`);
    planIds = await ask('Ids, separated by commas', 'claude-max');
  }
  const known = PLANS.map((plan) => plan.id).join(', ');
  if (!planIds) throw new engine.RuleError(`Name your AI subscriptions with --plan, e.g. --plan claude-max,codex-plus. Known: ${known}`);
  let subscriptions = [];
  try {
    for (const id of new Set(planIds.split(',').map((value) => value.trim()).filter(Boolean))) {
      const plan = PLANS.find((p) => p.id === id);
      if (!plan) throw new engine.RuleError(`Unknown plan "${id}". Known: ${known}`);
      subscriptions.push(plan);
    }
  } catch (error) {
    prompt?.close();
    throw error;
  }
  if (prompt) {
    console.log('\nHow many quest tokens are included per reset window? (small task 1, medium 2, large 4)');
    const tuned = [];
    for (const plan of subscriptions) {
      const allowance = Number(await ask(`  ${plan.name}: tokens`, plan.allowance));
      const resetHours = Number(await ask(`  ${plan.name}: resets every ... hours`, plan.resetHours));
      tuned.push(engine.normalizeSubscription({ ...plan, allowance, resetHours }));
    }
    subscriptions = tuned;
  }
  let quests = PRESETS[presetName].quests;
  if (prompt) {
    console.log('\nHow often per week? Enter 0 to leave a quest out.');
    const chosen = [];
    for (const quest of quests) {
      const timesPerWeek = Number(await ask(`  ${quest.name}`, quest.timesPerWeek));
      if (timesPerWeek === 0) continue;
      const photo = (await ask('    Photo as proof? y/n', 'n')).toLowerCase().startsWith('y');
      chosen.push(engine.normalizeQuest({ ...quest, timesPerWeek, proof: photo ? 'photo' : 'none' }));
    }
    quests = chosen;
    prompt.close();
  }
  const url = await store.transact((config) => {
    config.quests = structuredClone(quests);
    config.subscriptions = structuredClone(subscriptions);
    return baseUrl(config);
  });
  console.log(`\nSaved ${subscriptions.length} subscription(s) and ${quests.length} quests to ${store.file('config.json')}`);
  console.log(`Fine-tune them any time at ${url}/setup (needs "good-habits serve") or by asking your agent.`);
}

/** Command line flags are remembered, so links in tool results point to the right place. */
function webConfig() {
  return store.transact((config) => {
    if (options.host) config.web.host = options.host;
    if (options.port) config.web.port = Number(options.port);
    if (options['public-url'] !== undefined) config.web.publicUrl = options['public-url'];
    return { web: { ...config.web }, url: baseUrl(config) };
  });
}

async function serve() {
  const { startWeb } = await import('./web.js');
  const { web, url } = await webConfig();
  await startWeb(store, web);
  console.log(`Dashboard  ${url}\nMCP        ${url}/mcp`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(web.host)) {
    console.log('Reachable from other devices. They need the personal link: good-habits link');
  }
}

async function mcp() {
  const [{ createMcpServer }, { startWeb }, { StdioServerTransport }] = await Promise.all([
    import('./mcp.js'), import('./web.js'), import('@modelcontextprotocol/sdk/server/stdio.js'),
  ]);
  const { web } = await webConfig();
  // stdout belongs to the protocol. Several sessions may run at once: the first
  // one serves the web view, and another one takes over when it ends.
  const openWeb = () => startWeb(store, web).then(
    (server) => { server.unref(); clearInterval(retry); },
    (error) => { if (error.code !== 'EADDRINUSE') { console.error(`Web view unavailable: ${error.message}`); clearInterval(retry); } },
  );
  const retry = setInterval(openWeb, 15_000);
  retry.unref();
  await openWeb();
  await createMcpServer(store).connect(new StdioServerTransport());
  process.stdin.on('end', () => process.exit(0));
}

const span = (minutes) => (minutes >= 1440 ? `${Math.round(minutes / 1440)}d` : `${Math.round(minutes / 60)}h`);
const formatUsage = (windows) => windows
  .map(({ minutes, usedPercent }) => `${span(minutes)} ${usedPercent === null ? 'reset' : `${Math.round(usedPercent)}%`}`).join(' · ');

async function status() {
  const s = await (await backend()).status();
  if (!s.setupDone) console.log('Not set up yet, nothing is enforced. Run: good-habits init');
  if (s.weeklyGoalMet) console.log('Weekly goal met: tasks are free until Monday.');
  console.log(`Earned tokens: ${s.earned} (shared by all agents)`);
  for (const sub of s.subscriptions) {
    console.log(`  ${sub.name.padEnd(22)} ${sub.allowanceLeft}/${sub.allowance} included${sub.resetsAt ? `, resets ${new Date(sub.resetsAt).toLocaleString()}` : ''}`);
    if (sub.realUsage) console.log(`  ${''.padEnd(22)} real usage ${formatUsage(sub.realUsage.windows)}`);
  }
  if (s.forceSkip) console.log(`Force skip active: ${s.forceSkip.until ? `until ${new Date(s.forceSkip.until).toLocaleString()}` : 'next task'}`);
  if (s.lastAsk) console.log(`Last question: ${s.lastAsk.name}, ${new Date(s.lastAsk.at).toLocaleString()} (${s.lastAsk.answer?.replace('_', ' ') ?? 'no answer yet'})`);
  for (const q of s.quests) {
    console.log(`  ${q.id.padEnd(14)} ${`${q.done}/${q.timesPerWeek}`.padEnd(6)} ${q.status.replace('_', ' ').padEnd(14)} +${q.tokens} ${q.proof === 'photo' ? '(photo) ' : ''}${q.name}`);
  }
}

async function done() {
  if (!argument) throw new engine.RuleError('Which quest? See "good-habits status" for the ids.');
  const { complete, url } = await backend();
  const result = await complete(argument);
  if (result.status === 'proof_required') console.log(`This quest needs a photo: ${url}/?proof=${argument}`);
  else if (result.status === 'completed') console.log(`Nice! +${result.tokensEarned} tokens, ${result.earned} earned tokens left`);
  else console.log('Already done, enjoy the rest.');
}

async function skip() {
  const input = options.hours ? { mode: 'hours', hours: Number(options.hours) } : { mode: 'next_task' };
  const result = await (await backend()).skip({ ...input, reason: options.reason });
  console.log(result.until ? `Skipping until ${new Date(result.until).toLocaleString()}` : 'The next task is free.');
}

async function link() {
  if (await loadRemote(store)) throw new engine.RuleError('This computer uses a shared server. Run "good-habits link" there.');
  const key = await store.accessKey();
  const web = await store.transact((config) => ({ ...config.web }));
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${web.port}`);
  const bases = web.publicUrl ? [web.publicUrl.replace(/\/+$/, '')] : lan;
  console.log('Treat this link like a password:');
  for (const base of bases) console.log(`  ${base}/?key=${key}`);
  if (['127.0.0.1', 'localhost', '::1'].includes(web.host)) {
    console.log('The server only listens on this machine. Start it with "good-habits serve --host 0.0.0.0" to reach it from your phone.');
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function connect() {
  let remote = await loadRemote(store);
  if (options.url) {
    if (!options['key-file']) throw new engine.RuleError('Pass the access key of the server with --key-file FILE, or - for stdin');
    const key = (options['key-file'] === '-' ? await readStdin() : await fs.readFile(options['key-file'], 'utf8')).trim();
    if (!/^[\w-]{20,}$/.test(key)) throw new engine.RuleError('This does not look like an access key');
    remote = { url: new URL(options.url).href.replace(/\/+$/, ''), key };
    await remoteBackend(remote).status().catch((error) => { throw new Error(`Could not reach ${remote.url}: ${error.message}`); });
    await saveRemote(store, remote);
  }
  const results = await connectAgents(remote);
  console.log(results.join('\n') || 'Neither Claude Code nor Codex is installed here.');
  if (results.length) console.log('Restart open sessions to load the changes.');
}

async function usage() {
  const report = await codexUsage();
  if (report) await (await backend()).usage(report);
}

/** Must stay quick and quiet: Claude Code runs it after every reply. */
async function statusline() {
  const report = claudeUsage(JSON.parse(await readStdin() || '{}'));
  try {
    const { usage: send, status: get } = await backend();
    if (report) await send(report);
    const { earned, subscriptions } = await get();
    const plan = subscriptions.find((s) => s.agents.includes('Claude Code')) ?? subscriptions[0];
    const text = [`Quest tokens ${earned + (plan?.allowanceLeft ?? 0)}`];
    if (plan?.realUsage) text.push(formatUsage(plan.realUsage.windows));
    console.log(text.join(' · '));
  } catch {
    console.log('Quests offline');
  }
}

const commands = { init, serve, mcp, status, done, skip, link, connect, usage, statusline, help: () => console.log(HELP) };

try {
  if (!Object.hasOwn(commands, command)) throw new engine.RuleError(`Unknown command "${command}"\n\n${HELP}`);
  await commands[options.help ? 'help' : command]();
} catch (error) {
  console.error(error.code === 'EADDRINUSE' ? 'The port is already in use. Is good-habits already running?' : error.message);
  process.exitCode = 1;
}
