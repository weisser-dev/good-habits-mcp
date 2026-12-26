// "good-habits connect": registers the MCP server with the agents on this
// computer and installs the skill. Safe to repeat; other settings stay as they are.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SKILL = fileURLToPath(new URL('../skills/good-habits/SKILL.md', import.meta.url));
const MARKER = '[good-habits]';
const REMINDER = `${MARKER} If this message is a NEW task from the user, follow the good-habits skill: call start_task before you begin and finish_task when it is complete. For anything else, ignore this note and do not mention it.`;

const exists = (command) => run(command, ['--version']).then(() => true, () => false);
const read = (file) => fs.readFile(file, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '';
  throw error;
});

async function write(file, content) {
  // Follow links, so a settings file managed elsewhere stays a link.
  const target = await fs.realpath(file).catch(() => file);
  const mode = (await fs.stat(target).catch(() => null))?.mode ?? 0o600;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(`${target}.good-habits.tmp`, content, { mode });
  await fs.rename(`${target}.good-habits.tmp`, target);
}

async function installSkill(root) {
  await write(path.join(root, 'good-habits', 'SKILL.md'), await fs.readFile(SKILL, 'utf8'));
}

/** Adds the reminder hook, and the status line if the user has none. */
export function claudeSettings(text) {
  const settings = text.trim() ? JSON.parse(text) : {};
  settings.hooks ??= {};
  const others = (settings.hooks.UserPromptSubmit ?? []).filter((entry) => !JSON.stringify(entry).includes(MARKER));
  settings.hooks.UserPromptSubmit = [...others, { hooks: [{ type: 'command', command: `echo '${REMINDER}'` }] }];
  const free = !settings.statusLine;
  if (free) settings.statusLine = { type: 'command', command: 'good-habits statusline' };
  return { text: `${JSON.stringify(settings, null, 2)}\n`, statusLine: free || settings.statusLine.command?.includes('good-habits statusline') };
}

/** Replaces our own table and reports usage after each turn, unless `notify` is taken. */
export function codexConfig(text, remote) {
  const server = remote
    ? `url = ${JSON.stringify(`${remote.url}/mcp`)}\nhttp_headers = { Authorization = ${JSON.stringify(`Bearer ${remote.key}`)} }`
    : 'command = "good-habits"\nargs = ["mcp"]';
  const lines = text.split('\n');
  const kept = [];
  let ours = false;
  for (const line of lines) {
    if (/^\s*\[/.test(line)) ours = /^\s*\[mcp_servers\.good-habits[.\]]/.test(line);
    if (!ours) kept.push(line);
  }
  const rest = kept.join('\n').trimEnd();
  const topLevel = rest.split(/^\s*\[/m)[0];
  const taken = /^\s*notify\s*=/m.test(topLevel);
  const notify = 'notify = ["good-habits", "usage"]';
  const body = taken ? rest : `${notify}\n${rest}`;
  return { text: `${body.trimEnd()}\n\n[mcp_servers.good-habits]\n${server}\n`, notify: !taken || topLevel.includes(notify) };
}

async function connectClaude(home, remote) {
  await run('claude', ['mcp', 'remove', '--scope', 'user', 'good-habits']).catch(() => {});
  const target = remote
    ? ['--transport', 'http', 'good-habits', `${remote.url}/mcp`, '--header', `Authorization: Bearer ${remote.key}`]
    : ['good-habits', '--', 'good-habits', 'mcp'];
  await run('claude', ['mcp', 'add', '--scope', 'user', ...target]).catch((error) => {
    // The message of execFile contains the whole command line, including the key.
    throw new Error(`claude mcp add failed with exit code ${error.code}`);
  });
  const root = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  await installSkill(path.join(root, 'skills'));
  const file = path.join(root, 'settings.json');
  const settings = claudeSettings(await read(file));
  await write(file, settings.text);
  return settings.statusLine ? 'MCP, skill, reminder, plan usage' : 'MCP, skill, reminder (you have your own status line, so no plan usage)';
}

async function connectCodex(home, remote) {
  const file = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
  const config = codexConfig(await read(file), remote);
  await write(file, config.text);
  await installSkill(path.join(home, '.agents', 'skills'));
  return config.notify ? 'MCP, skill, plan usage' : 'MCP, skill (your own notify command is kept, so no plan usage)';
}

export async function connectAgents(remote, home = os.homedir()) {
  const results = [];
  for (const [command, name, connect] of [['claude', 'Claude Code', connectClaude], ['codex', 'Codex', connectCodex]]) {
    if (await exists(command)) results.push(`${name}: ${await connect(home, remote)}`);
  }
  return results;
}
