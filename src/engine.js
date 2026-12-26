// The rules of the game. Pure functions without I/O, so the exact same code
// runs in the MCP server, the web view, the tests and the browser demo.
// Every mutating function changes the given `state` in place.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ABANDONED_AFTER = 7 * 24 * HOUR;
export const SIZES = ['small', 'medium', 'large'];

export class RuleError extends Error {}

// ---------------------------------------------------------------- calendar

export function dayKey(now) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Monday 00:00 local time of the week containing `now`. */
export function weekStart(now) {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime();
}

/** Days since 1970-01-01 of the local calendar date; immune to daylight saving time. */
function dayNumber(now) {
  const d = new Date(now);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / (24 * HOUR);
}

/**
 * The period a quest is counted in: `weeks` whole weeks, beginning on a Monday.
 * Periods are aligned to a fixed Monday, so all sessions agree on them.
 */
function period(weeks, now) {
  const monday = new Date(weekStart(now));
  const week = Math.floor((dayNumber(now) + 3) / 7); // 1970-01-01 was a Thursday
  const passed = week % weeks;
  const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - passed * 7).getTime();
  const day = dayNumber(now) - dayNumber(start) + 1;
  return { start, day, days: weeks * 7, lastWeek: passed === weeks - 1 };
}

const clock = (now) => new Date(now).toTimeString().slice(0, 5);

/** True inside a daily time window; it may cross midnight. */
export function inWindow({ start, end }, now) {
  const current = clock(now);
  if (start === end) return false;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

// ------------------------------------------------------------------ config

export const DEFAULT_SETTINGS = {
  taskCosts: { small: 1, medium: 2, large: 4 },
  askWhenSpentPercent: 80,
  askCooldownMinutes: 45,
  maxQuestionsPerDay: 4,
  snoozeMinutes: 45,
  quietHours: { start: '00:00', end: '06:00' },
  proofRetentionDays: 30,
};

export const DEFAULT_WEB = { host: '127.0.0.1', port: 4664, publicUrl: '' };

function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RuleError(`${label} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

function text(value, label, max) {
  if (typeof value !== 'string' || !value.trim()) throw new RuleError(`${label} must not be empty`);
  if (value.trim().length > max) throw new RuleError(`${label} must be at most ${max} characters`);
  return value.trim();
}

export function slug(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

const isTime = (value) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

function normalizeWindow({ start, end } = {}, label) {
  if (!isTime(start) || !isTime(end)) throw new RuleError(`${label} needs start and end times like 15:30`);
  return { start, end };
}

export function normalizeQuest(input) {
  const name = text(input.name, 'Quest name', 80);
  const id = input.id ?? slug(name);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) {
    throw new RuleError('Quest id must use lowercase letters, digits and dashes');
  }
  const proof = input.proof ?? 'none';
  if (!['none', 'photo'].includes(proof)) throw new RuleError('Quest proof must be "none" or "photo"');
  const windows = input.windows ?? [];
  if (!Array.isArray(windows) || windows.length > 6) throw new RuleError('windows must be a list of up to 6 time windows');
  return {
    id,
    name,
    question: input.question ? text(input.question, 'Quest question', 200) : `Have you done "${name}" today?`,
    timesPerWeek: integer(input.timesPerWeek ?? 1, 'timesPerWeek', 1, 21),
    everyWeeks: integer(input.everyWeeks ?? 1, 'everyWeeks', 1, 12),
    windows: windows.map((w) => normalizeWindow(w, 'A quest time window')),
    minutes: integer(input.minutes ?? 10, 'minutes', 1, 600),
    tokens: integer(input.tokens ?? 2, 'tokens', 1, 20),
    required: input.required ?? true ? true : false,
    proof,
  };
}

export function normalizeSettings(input = {}) {
  const s = {
    ...DEFAULT_SETTINGS,
    ...input,
    taskCosts: { ...DEFAULT_SETTINGS.taskCosts, ...input.taskCosts },
    quietHours: { ...DEFAULT_SETTINGS.quietHours, ...input.quietHours },
  };
  return {
    taskCosts: Object.fromEntries(SIZES.map((z) => [z, integer(s.taskCosts[z], `Cost of a ${z} task`, 0, 100)])),
    askWhenSpentPercent: integer(s.askWhenSpentPercent, 'askWhenSpentPercent', 0, 100),
    askCooldownMinutes: integer(s.askCooldownMinutes, 'askCooldownMinutes', 0, 1440),
    maxQuestionsPerDay: integer(s.maxQuestionsPerDay, 'maxQuestionsPerDay', 0, 50),
    snoozeMinutes: integer(s.snoozeMinutes, 'snoozeMinutes', 1, 1440),
    quietHours: normalizeWindow(s.quietHours, 'quietHours'),
    proofRetentionDays: integer(s.proofRetentionDays, 'proofRetentionDays', 0, 3650),
  };
}

/**
 * An AI plan the user pays for. `allowance` quest tokens are included in every
 * reset window; `agents` are the names of the agents running on this plan.
 */
export function normalizeSubscription(input) {
  const name = text(input.name, 'Subscription name', 60);
  const id = input.id ?? slug(name);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) {
    throw new RuleError('Subscription id must use lowercase letters, digits and dashes');
  }
  const agents = input.agents ?? [];
  if (!Array.isArray(agents) || agents.length > 20) throw new RuleError('agents must be a list of up to 20 names');
  return {
    id,
    name,
    agents: agents.map((a) => text(a, 'Agent name', 80)),
    allowance: integer(input.allowance ?? 3, 'allowance', 0, 100),
    resetHours: integer(input.resetHours ?? 24, 'resetHours', 1, 744),
  };
}

function assertUnique(list, label) {
  if (new Set(list.map((entry) => entry.id)).size !== list.length) {
    throw new RuleError(`Two ${label} share the same id; give them different names`);
  }
}

export function normalizeConfig(input) {
  if (!Array.isArray(input?.quests)) throw new RuleError('quests must be a list');
  if (input.quests.length > 50) throw new RuleError('At most 50 quests are allowed');
  const quests = input.quests.map(normalizeQuest);
  assertUnique(quests, 'quests');
  const subscriptions = (input.subscriptions ?? []).map(normalizeSubscription);
  if (subscriptions.length > 20) throw new RuleError('At most 20 subscriptions are allowed');
  assertUnique(subscriptions, 'subscriptions');
  const web = { ...DEFAULT_WEB, ...input.web };
  integer(web.port, 'web.port', 0, 65535);
  if (web.publicUrl && !/^https?:\/\/[^\s/]+/.test(web.publicUrl)) throw new RuleError('web.publicUrl must start with http:// or https://');
  return { subscriptions, quests, settings: normalizeSettings(input.settings), web };
}

/** Nothing is enforced until the user has named their plans and quests. */
export const isSetUp = (config) => config.subscriptions.length > 0 && config.quests.length > 0;

function upsert(list, normalize, input, label) {
  const id = input.id ?? slug(text(input.name, `${label} name`, 80));
  const index = list.findIndex((entry) => entry.id === id);
  const entry = normalize(index < 0 ? { ...input, id } : { ...list[index], ...input, id });
  if (index < 0) list.push(entry);
  else list[index] = entry;
  return { status: index < 0 ? 'created' : 'updated', [label.toLowerCase()]: entry };
}

export const saveQuest = (config, input) => upsert(config.quests, normalizeQuest, input, 'Quest');
export const saveSubscription = (config, input) => (
  upsert(config.subscriptions, normalizeSubscription, input, 'Subscription'));

export function removeQuest(config, id) {
  const quest = findQuest(config, id);
  config.quests = config.quests.filter((q) => q !== quest);
  return { status: 'removed', quest };
}

export function removeSubscription(config, id) {
  const subscription = config.subscriptions.find((s) => s.id === id);
  if (!subscription) throw new RuleError(`Unknown subscription "${id}"`);
  config.subscriptions = config.subscriptions.filter((s) => s !== subscription);
  return { status: 'removed', subscription };
}

function findQuest(config, id) {
  const quest = config.quests.find((q) => q.id === id);
  if (!quest) {
    throw new RuleError(`Unknown quest "${id}". Known quests: ${config.quests.map((q) => q.id).join(', ') || 'none'}`);
  }
  return quest;
}

// ------------------------------------------------------------------- state

export function newState() {
  return {
    version: 1,
    earned: 0, // tokens from quests, shared by all subscriptions
    earnedPeak: 0, // earned balance right after the last quest, to know how much of it is spent
    windows: {}, // subscription id -> { startedAt, used }
    completions: [],
    tasks: [],
    skips: [],
    skip: null,
    ask: { lastAt: 0, lastQuestId: '', lastAgent: '', lastAnswer: null, day: '', count: 0, snoozed: {}, pausedUntil: 0 },
    usage: {}, // subscription id -> real plan usage as reported by its agent
  };
}

/** Housekeeping. Must run before every other state function. */
export function tick(config, state, now) {
  if (state.skip?.until && state.skip.until <= now) state.skip = null;
  if (state.ask.day !== dayKey(now)) Object.assign(state.ask, { day: dayKey(now), count: 0 });
  for (const { id, resetHours } of config.subscriptions) {
    // Like the usage windows of AI plans: a window opens with its first task.
    if (state.windows[id] && now - state.windows[id].startedAt >= resetHours * HOUR) {
      delete state.windows[id];
      if (state.earned === 0) state.earnedPeak = 0;
    }
  }
  for (const task of state.tasks) {
    if (!task.finishedAt && now - task.startedAt > ABANDONED_AFTER) Object.assign(task, { finishedAt: now, abandoned: true });
  }
  state.completions = state.completions.slice(-2000);
  state.tasks = state.tasks.slice(-500);
  state.skips = state.skips.slice(-500);
}

// ------------------------------------------------------------------ tokens

/** Finds the plan an agent runs on: by id, by agent name, else the first one. */
export function resolveSubscription(config, { subscription, agent }) {
  if (subscription) {
    const match = config.subscriptions.find((s) => s.id === subscription);
    if (!match) {
      throw new RuleError(`Unknown subscription "${subscription}". Known: ${config.subscriptions.map((s) => s.id).join(', ') || 'none'}`);
    }
    return match;
  }
  const plain = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const wanted = plain(agent);
  return config.subscriptions.find((s) => s.agents.some((a) => plain(a) === wanted))
    ?? config.subscriptions.find((s) => s.agents.some((a) => plain(a) && (wanted.includes(plain(a)) || (wanted && plain(a).includes(wanted)))))
    ?? config.subscriptions[0];
}

export function wallet(state, subscription) {
  const window = state.windows[subscription.id];
  const allowanceLeft = Math.max(0, subscription.allowance - (window?.used ?? 0));
  const available = allowanceLeft + state.earned;
  const total = subscription.allowance + Math.max(state.earnedPeak, state.earned);
  return {
    subscription: subscription.id,
    available,
    allowanceLeft,
    allowance: subscription.allowance,
    earned: state.earned,
    spentPercent: total ? Math.round((1 - available / total) * 100) : 100,
    resetsAt: window ? new Date(window.startedAt + subscription.resetHours * HOUR).toISOString() : null,
  };
}

/** Takes the plan's own allowance first, then earned tokens, and never goes below zero. */
function spend(state, subscription, amount, now) {
  const fromAllowance = Math.min(amount, wallet(state, subscription).allowanceLeft);
  const fromEarned = Math.min(amount - fromAllowance, state.earned);
  if (fromAllowance) {
    state.windows[subscription.id] ??= { startedAt: now, used: 0 };
    state.windows[subscription.id].used += fromAllowance;
  }
  state.earned -= fromEarned;
  return { fromAllowance, fromEarned };
}

// ------------------------------------------------------------------ quests

/**
 * Spreads the target over the week, so a quest only becomes due when the user
 * is behind pace: 7x is due daily, 3x from Tuesday, 1x from Thursday. With
 * `everyWeeks` the target counts for that many weeks instead of one.
 */
export function questProgress(config, state, now) {
  const today = dayKey(now);
  return config.quests.map((quest) => {
    const { start, day, days, lastWeek } = period(quest.everyWeeks, now);
    const daysLeft = days - day + 1;
    const week = state.completions.filter((c) => c.questId === quest.id && !c.undone && c.at >= start && c.at <= now);
    const done = week.length;
    const doneToday = week.filter((c) => dayKey(c.at) === today).length;
    const perDay = Math.ceil(quest.timesPerWeek / days);
    const remaining = Math.max(0, quest.timesPerWeek - done);
    const behind = done < Math.round((quest.timesPerWeek * day) / days) || remaining >= daysLeft * perDay;
    let status = 'upcoming';
    if (remaining === 0) status = 'week_complete';
    else if (doneToday >= perDay) status = 'done_today';
    else if (behind) status = 'due';
    return { ...quest, done, doneToday, remaining, status, mayWait: !lastWeek, urgency: remaining / (daysLeft * perDay) };
  });
}

/** All required quests of this week are done: AI usage is free until Monday. Longer periods may wait for their last week. */
export function weeklyGoalMet(progress) {
  const required = progress.filter((q) => q.required);
  return required.length > 0 && required.every((q) => q.remaining === 0 || q.mayWait);
}

export function completeQuest(config, state, now, questId, { via = 'web', proof = null } = {}) {
  const quest = findQuest(config, questId);
  const progress = questProgress(config, state, now).find((q) => q.id === questId);
  if (['week_complete', 'done_today'].includes(progress.status)) {
    return { status: progress.status, tokensEarned: 0, earned: state.earned };
  }
  if (quest.proof === 'photo' && !proof) return { status: 'proof_required', tokensEarned: 0, earned: state.earned };
  if (proof && state.completions.some((c) => c.proof?.sha256 === proof.sha256 && !c.undone)) {
    throw new RuleError('This photo was already used. Please take a new one.');
  }
  const completion = {
    id: crypto.randomUUID(), questId, name: quest.name, at: now, tokens: quest.tokens, via, proof,
  };
  state.completions.push(completion);
  state.earned += quest.tokens;
  state.earnedPeak = state.earned;
  delete state.ask.snoozed[questId];
  if (state.ask.lastQuestId === questId) state.ask.lastAnswer = 'done';
  return { status: 'completed', completionId: completion.id, tokensEarned: quest.tokens, earned: state.earned };
}

export function undoCompletion(state, id) {
  const completion = state.completions.find((c) => c.id === id && !c.undone);
  if (!completion) throw new RuleError('Nothing to undo');
  completion.undone = true;
  state.earned = Math.max(0, state.earned - completion.tokens);
  state.earnedPeak = Math.max(state.earned, state.earnedPeak - completion.tokens);
  return { status: 'undone', earned: state.earned };
}

/** The user said "not yet": ask about this quest again later, not in every session. */
export function postponeQuest(config, state, now, questId) {
  findQuest(config, questId);
  const notBefore = now + config.settings.snoozeMinutes * MINUTE;
  state.ask.snoozed[questId] = notBefore;
  if (state.ask.lastQuestId === questId) state.ask.lastAnswer = 'not_yet';
  return { status: 'postponed', notBefore: new Date(notBefore).toISOString() };
}

export function pauseQuestions(state, now, minutes) {
  integer(minutes, 'minutes', 0, 1440);
  state.ask.pausedUntil = now + minutes * MINUTE;
  return { status: minutes ? 'paused' : 'resumed', until: new Date(state.ask.pausedUntil).toISOString() };
}

/**
 * Decides whether this new request may carry a question, and which one.
 * All limits are shared by every agent and session.
 */
function nextQuestion(config, state, now, { spentPercent, agent }, random) {
  const { ask } = state;
  const { settings } = config;
  if (spentPercent < settings.askWhenSpentPercent) return null;
  if (now < ask.pausedUntil || inWindow(settings.quietHours, now)) return null;
  if (now - ask.lastAt < settings.askCooldownMinutes * MINUTE) return null;
  if (ask.count >= settings.maxQuestionsPerDay) return null;

  let open = questProgress(config, state, now)
    .filter((q) => ['due', 'upcoming'].includes(q.status) && !(ask.snoozed[q.id] > now))
    .filter((q) => !q.windows.length || q.windows.some((w) => inWindow(w, now)));
  if (open.length > 1) open = open.filter((q) => q.id !== ask.lastQuestId);
  if (!open.length) return null;
  // Required quests that are behind schedule first, bonus quests last. Among
  // equals, a quest whose time window is open now goes before one that can wait.
  const rank = (q) => (q.required ? 4 : 0) + (q.status === 'due' ? 2 : 0) + (q.windows.length ? 1 : 0) + q.urgency / 100;
  const top = Math.max(...open.map(rank));
  const candidates = open.filter((q) => rank(q) === top);
  const quest = candidates[Math.floor(random() * candidates.length)];
  Object.assign(ask, { lastAt: now, lastQuestId: quest.id, lastAgent: agent, lastAnswer: null, count: ask.count + 1 });
  return { questId: quest.id, question: quest.question, minutes: quest.minutes, tokens: quest.tokens, proof: quest.proof };
}

// ------------------------------------------------------------------- tasks

/**
 * The only place that can say no, and only to a new request from the user.
 * Existing work is always allowed, free of charge and free of questions.
 */
export function startTask(config, state, now, input, random = Math.random) {
  const title = text(input.title, 'Task title', 200);
  const agent = text(input.agent ?? 'agent', 'Agent name', 80);
  const size = input.size ?? 'medium';
  if (!SIZES.includes(size)) throw new RuleError(`size must be one of ${SIZES.join(', ')}`);

  if (input.newUserRequest === false) return { allowed: true, taskId: null, coveredBy: 'existing_work', cost: 0, ask: null };
  const running = state.tasks.find((t) => !t.finishedAt && t.title === title && t.agent === agent);
  if (running) return { allowed: true, taskId: running.id, coveredBy: 'already_running', cost: 0, ask: null };

  const cost = config.settings.taskCosts[size];
  const setUp = isSetUp(config);
  const subscription = setUp ? resolveSubscription(config, { ...input, agent }) : null;
  const progress = questProgress(config, state, now);
  let coveredBy;
  if (!setUp) coveredBy = 'setup_pending';
  else if (state.skip) coveredBy = 'force_skip';
  else if (weeklyGoalMet(progress)) coveredBy = 'weekly_goal';
  else if (wallet(state, subscription).available >= cost) coveredBy = 'tokens';
  else {
    return { allowed: false, cost, wallet: wallet(state, subscription), suggestedQuests: suggestions(progress) };
  }

  const paid = coveredBy === 'tokens' ? spend(state, subscription, cost, now) : { fromAllowance: 0, fromEarned: 0 };
  const task = {
    id: crypto.randomUUID(), title, size, agent, subscription: subscription?.id ?? null,
    coveredBy, paid, startedAt: now, finishedAt: null,
  };
  state.tasks.push(task);
  if (state.skip?.mode === 'next_task') state.skip = null;
  const after = subscription && wallet(state, subscription);
  return {
    allowed: true,
    taskId: task.id,
    coveredBy,
    cost: paid.fromAllowance + paid.fromEarned,
    wallet: after,
    ask: coveredBy === 'tokens' ? nextQuestion(config, state, now, { spentPercent: after.spentPercent, agent }, random) : null,
  };
}

/** Never refuses: a running task may always be completed. */
export function finishTask(config, state, now, taskId, actualSize) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) throw new RuleError('Unknown task id');
  if (actualSize !== undefined && !SIZES.includes(actualSize)) {
    throw new RuleError(`actualSize must be one of ${SIZES.join(', ')}`);
  }
  if (task.finishedAt && !task.abandoned) return { status: 'already_finished' };
  const subscription = config.subscriptions.find((s) => s.id === task.subscription);
  if (actualSize && actualSize !== task.size) {
    if (task.coveredBy === 'tokens' && subscription) settle(config, state, now, task, subscription, actualSize);
    task.size = actualSize;
  }
  task.finishedAt = now;
  delete task.abandoned;
  return { status: 'finished', cost: task.paid.fromAllowance + task.paid.fromEarned, wallet: subscription ? wallet(state, subscription) : null };
}

/** Charges or refunds the difference between the estimated and the actual size. */
function settle(config, state, now, task, subscription, actualSize) {
  const { paid } = task;
  const difference = config.settings.taskCosts[actualSize] - paid.fromAllowance - paid.fromEarned;
  if (difference > 0) {
    const extra = spend(state, subscription, difference, now);
    paid.fromAllowance += extra.fromAllowance;
    paid.fromEarned += extra.fromEarned;
    return;
  }
  const toEarned = Math.min(-difference, paid.fromEarned);
  const toAllowance = Math.min(-difference - toEarned, paid.fromAllowance);
  state.earned += toEarned;
  paid.fromEarned -= toEarned;
  paid.fromAllowance -= toAllowance;
  const window = state.windows[subscription.id];
  if (window && window.startedAt <= task.startedAt) window.used = Math.max(0, window.used - toAllowance);
}

const suggestions = (progress) => progress
  .filter((q) => ['due', 'upcoming'].includes(q.status))
  .sort((a, b) => (b.status === 'due') - (a.status === 'due') || b.urgency - a.urgency || a.minutes - b.minutes)
  .slice(0, 3)
  .map(({ id, name, minutes, tokens, proof }) => ({ id, name, minutes, tokens, proof }));

// -------------------------------------------------------------- force skip

export function forceSkip(state, now, { mode = 'next_task', hours = 2, reason = '' } = {}) {
  if (!['next_task', 'hours'].includes(mode)) throw new RuleError('mode must be next_task or hours');
  if (mode === 'hours') integer(hours, 'hours', 1, 24);
  if (typeof reason !== 'string' || reason.length > 200) throw new RuleError('reason must be at most 200 characters');
  state.skip = { mode, until: mode === 'hours' ? now + hours * 60 * MINUTE : null, reason: reason.trim() };
  state.skips.push({ at: now, mode, hours: mode === 'hours' ? hours : null, reason: reason.trim() });
  return { status: 'skip_active', ...state.skip };
}

export function cancelSkip(state) {
  state.skip = null;
  return { status: 'skip_cancelled' };
}

// -------------------------------------------------------------- real usage

/**
 * Stores how much of a plan is really used, as reported by the agent's own
 * client. It is shown to the user and does not change any token.
 */
export function reportUsage(config, state, now, { agent = '', subscription, at = now, windows }) {
  const plan = resolveSubscription(config, { subscription, agent });
  if (!plan) throw new RuleError('Add a subscription first');
  if (!Array.isArray(windows) || !windows.length || windows.length > 10) throw new RuleError('windows must list 1 to 10 usage windows');
  if (!Number.isFinite(at) || at > now + 5 * MINUTE) throw new RuleError('at must be a time in the past, in milliseconds');
  const reported = windows.map(({ minutes, usedPercent, resetsAt }) => {
    if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 1000) throw new RuleError('usedPercent must be a percentage');
    if (!Number.isFinite(resetsAt)) throw new RuleError('resetsAt must be a time in milliseconds');
    return { minutes: integer(minutes, 'minutes', 1, 100_000), usedPercent: Math.round(usedPercent * 10) / 10, resetsAt };
  });
  const known = state.usage[plan.id];
  state.usage[plan.id] = {
    at: Math.max(at, known?.at ?? 0),
    agent: text(agent || plan.name, 'Agent name', 80),
    windows: reported.map((next) => newerWindow(known?.windows.find((w) => w.minutes === next.minutes), next)),
  };
  return { status: 'saved', subscription: plan.id };
}

/**
 * Idle sessions keep reporting old numbers. Usage only grows within a window,
 * so the later window wins, and within the same window the higher value.
 */
function newerWindow(known, next) {
  if (!known) return next;
  const sameWindow = Math.abs(known.resetsAt - next.resetsAt) < 5 * MINUTE;
  if (sameWindow) return known.usedPercent > next.usedPercent ? known : next;
  return known.resetsAt > next.resetsAt ? known : next;
}

function realUsage(state, id, now) {
  const usage = state.usage[id];
  if (!usage) return null;
  return {
    reportedAt: new Date(usage.at).toISOString(),
    reportedBy: usage.agent,
    // A window that has reset since the report says nothing about the present.
    windows: usage.windows.map(({ minutes, usedPercent, resetsAt }) => (resetsAt > now
      ? { minutes, usedPercent, resetsAt: new Date(resetsAt).toISOString() }
      : { minutes, usedPercent: null, resetsAt: null })),
  };
}

// ------------------------------------------------------------------ status

function lastQuestion(config, state) {
  const { lastAt, lastQuestId, lastAgent, lastAnswer } = state.ask;
  if (!lastAt) return null;
  const name = config.quests.find((q) => q.id === lastQuestId)?.name ?? lastQuestId;
  return { at: new Date(lastAt).toISOString(), questId: lastQuestId, name, askedBy: lastAgent || null, answer: lastAnswer ?? null };
}

export function getStatus(config, state, now) {
  const quests = questProgress(config, state, now);
  return {
    setupDone: isSetUp(config),
    earned: state.earned,
    subscriptions: config.subscriptions.map((s) => ({ name: s.name, agents: s.agents, ...wallet(state, s), realUsage: realUsage(state, s.id, now) })),
    taskCosts: config.settings.taskCosts,
    lastAsk: lastQuestion(config, state),
    nextAskNotBefore: new Date(Math.max(state.ask.lastAt + config.settings.askCooldownMinutes * MINUTE, state.ask.pausedUntil, now)).toISOString(),
    questionsToday: { asked: state.ask.count, max: config.settings.maxQuestionsPerDay },
    weeklyGoalMet: weeklyGoalMet(quests),
    forceSkip: state.skip,
    skipsThisWeek: state.skips.filter((s) => s.at >= weekStart(now)).length,
    questionsPausedUntil: state.ask.pausedUntil > now ? new Date(state.ask.pausedUntil).toISOString() : null,
    quests: quests.map(({ urgency, mayWait, ...quest }) => quest),
    runningTasks: state.tasks.filter((t) => !t.finishedAt).map(({ id, title, size, agent, subscription, startedAt }) => (
      { id, title, size, agent, subscription, startedAt: new Date(startedAt).toISOString() })),
  };
}
