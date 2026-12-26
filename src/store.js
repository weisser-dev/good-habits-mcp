// File storage shared by every agent session on this machine.
// One lock file guards the read-modify-write cycle across processes.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newState, normalizeConfig, tick } from './engine.js';
import { PRESETS } from './presets.js';

const LOCK_TIMEOUT = 5_000;
const LOCK_STALE = 15_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Store {
  constructor({ dir = process.env.GOOD_HABITS_HOME || path.join(os.homedir(), '.good-habits'), now = Date.now } = {}) {
    this.dir = path.resolve(dir);
    this.now = now;
    this.proofDir = path.join(this.dir, 'proofs');
  }

  file(name) {
    return path.join(this.dir, name);
  }

  /** Returns the parsed file and its raw text, to detect changes later. */
  async #read(name) {
    try {
      const text = await fs.readFile(this.file(name), 'utf8');
      return { text, value: JSON.parse(text) };
    } catch (error) {
      if (error.code === 'ENOENT') return { text: null, value: null };
      if (error instanceof SyntaxError) throw new Error(`${this.file(name)} is not valid JSON: ${error.message}`);
      throw error;
    }
  }

  async #write(name, content) {
    const temporary = this.file(`${name}.${process.pid}.tmp`);
    await fs.writeFile(temporary, content, { mode: 0o600 });
    await fs.rename(temporary, this.file(name));
  }

  async #locked(action) {
    await fs.mkdir(this.proofDir, { recursive: true, mode: 0o700 });
    const lock = this.file('lock');
    const deadline = Date.now() + LOCK_TIMEOUT;
    for (;;) {
      try {
        await (await fs.open(lock, 'wx')).close();
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const stat = await fs.stat(lock).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > LOCK_STALE) await fs.rm(lock, { force: true });
        else if (Date.now() > deadline) throw new Error(`Could not lock ${this.dir}; delete ${lock} if no process is using it`);
        else await sleep(10 + Math.random() * 20);
      }
    }
    try {
      return await action();
    } finally {
      await fs.rm(lock, { force: true });
    }
  }

  /** Runs `action(config, state, now)` exclusively and saves whatever it changed. */
  transact(action) {
    return this.#locked(async () => {
      const savedConfig = await this.#read('config.json');
      const savedState = await this.#read('state.json');
      const config = normalizeConfig(savedConfig.value ?? { subscriptions: [], quests: PRESETS.balanced.quests });
      const state = { ...newState(), ...savedState.value };
      const now = this.now();
      tick(config, state, now);
      const result = await action(config, state, now);
      await this.#purgeProofs(config, state, now);
      const nextConfig = JSON.stringify(normalizeConfig(config), null, 2);
      const nextState = JSON.stringify(state, null, 2);
      if (nextConfig !== savedConfig.text) await this.#write('config.json', nextConfig);
      if (nextState !== savedState.text) await this.#write('state.json', nextState);
      return result;
    });
  }

  async #purgeProofs(config, state, now) {
    const oldest = now - config.settings.proofRetentionDays * 86_400_000;
    for (const { proof, at, undone } of state.completions) {
      if (proof?.file && (at < oldest || undone)) {
        await fs.rm(path.join(this.proofDir, proof.file), { force: true });
        proof.file = null; // the hash stays, so an old photo cannot be used twice
      }
    }
  }

  /** Secret for every request that does not come from this machine. */
  accessKey() {
    return this.#locked(async () => {
      const existing = await fs.readFile(this.file('access-key'), 'utf8').catch(() => '');
      if (existing.trim()) return existing.trim();
      const key = randomBytes(24).toString('base64url');
      await this.#write('access-key', key);
      return key;
    });
  }
}

export function baseUrl(config) {
  return (config.web.publicUrl || `http://localhost:${config.web.port}`).replace(/\/+$/, '');
}
