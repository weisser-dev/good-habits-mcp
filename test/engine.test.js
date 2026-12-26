import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as engine from '../src/engine.js';
import { PLANS, PRESETS } from '../src/presets.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (day, hour = 12, minute = 0) => new Date(2027, 0, day, hour, minute).getTime(); // 2027-01-04 is a Monday
const MONDAY = 4;
const SUNDAY = 10;
const first = () => 0;

const quest = (name, extra) => ({ name, timesPerWeek: 7, tokens: 2, ...extra });

function game({ quests = [quest('Walk')], subscriptions = [{ name: 'Claude Max', agents: ['Claude Code'], allowance: 5, resetHours: 5 }], settings } = {}) {
  const config = engine.normalizeConfig({ quests, subscriptions, settings });
  const state = engine.newState();
  return {
    config,
    state,
    start(now, input = {}) {
      engine.tick(config, state, now);
      return engine.startTask(config, state, now, { title: `Task ${Math.random()}`, agent: 'Claude Code', size: 'small', ...input }, first);
    },
    finish(now, id, size) { engine.tick(config, state, now); return engine.finishTask(config, state, now, id, size); },
    done(now, id, options) { engine.tick(config, state, now); return engine.completeQuest(config, state, now, id, options); },
    progress: (now) => engine.questProgress(config, state, now),
  };
}

test('presets and plans are valid', () => {
  for (const { quests } of Object.values(PRESETS)) {
    const config = engine.normalizeConfig({ quests, subscriptions: PLANS });
    assert.deepEqual(config.quests, quests);
    assert.deepEqual(config.subscriptions, PLANS);
  }
});

test('nothing is enforced before subscriptions are named', () => {
  const g = game({ subscriptions: [] });
  for (let i = 0; i < 20; i += 1) {
    const result = g.start(at(MONDAY), { size: 'large' });
    assert.equal(result.coveredBy, 'setup_pending');
    assert.equal(result.ask, null);
  }
});

test('a plan includes tokens per window; earned tokens come second', () => {
  const g = game();
  g.done(at(MONDAY, 8), 'walk');
  g.start(at(MONDAY, 9), { size: 'large' });
  assert.equal(g.state.earned, 2);
  const result = g.start(at(MONDAY, 9), { size: 'medium' });
  assert.deepEqual([result.wallet.allowanceLeft, result.wallet.earned], [0, 1]);
  assert.equal(g.start(at(MONDAY, 9), { size: 'medium' }).allowed, false);
});

test('the window resets after its length, counted from its first task', () => {
  const g = game();
  g.start(at(MONDAY, 9), { size: 'large' });
  assert.equal(g.start(at(MONDAY, 13, 59), { size: 'large' }).allowed, false);
  assert.equal(g.start(at(MONDAY, 14), { size: 'large' }).allowed, true);
});

test('each subscription has its own allowance, earned tokens are shared', () => {
  const g = game({
    subscriptions: [
      { name: 'Claude Max', agents: ['Claude Code'], allowance: 4, resetHours: 5 },
      { name: 'Codex Plus', agents: ['Codex'], allowance: 1, resetHours: 5 },
    ],
  });
  assert.equal(g.start(at(MONDAY), { size: 'large' }).allowed, true);
  assert.equal(g.start(at(MONDAY)).allowed, false);
  assert.equal(g.start(at(MONDAY), { agent: 'codex-mcp-client' }).wallet.subscription, 'codex-plus');
  assert.equal(g.start(at(MONDAY), { agent: 'codex' }).allowed, false);
  g.done(at(MONDAY), 'walk');
  assert.equal(g.start(at(MONDAY), { agent: 'Codex' }).allowed, true);
  assert.equal(g.start(at(MONDAY), { agent: 'Claude Code' }).allowed, true);
  assert.equal(g.state.earned, 0);
});

test('subscriptions resolve by id, by agent name, and fall back to the first', () => {
  const { config } = game({ subscriptions: [{ name: 'A', agents: ['Claude Code'] }, { name: 'B', agents: ['Codex'] }] });
  const id = (input) => engine.resolveSubscription(config, input).id;
  assert.equal(id({ agent: 'claude-code' }), 'a');
  assert.equal(id({ agent: 'CODEX CLI' }), 'b');
  assert.equal(id({ agent: 'unknown' }), 'a');
  assert.equal(id({ agent: 'claude', subscription: 'b' }), 'b');
  assert.throws(() => id({ agent: 'x', subscription: 'nope' }), /Known: a, b/);
});

test('a question comes only after 80 percent of the tokens are spent', () => {
  const g = game();
  for (let i = 0; i < 3; i += 1) assert.equal(g.start(at(MONDAY)).ask, null);
  const fourth = g.start(at(MONDAY));
  assert.equal(fourth.wallet.spentPercent, 80);
  assert.equal(fourth.ask.questId, 'walk');
});

test('freshly earned tokens silence questions until they are mostly spent', () => {
  const g = game({ quests: [quest('Walk', { tokens: 10 }), quest('Read')], settings: { askCooldownMinutes: 0 } });
  g.start(at(MONDAY), { size: 'large' });
  g.done(at(MONDAY), 'walk'); // 1 included + 10 earned of 15
  let asked = 0;
  while (!asked) {
    const { ask, wallet } = g.start(at(MONDAY));
    if (ask) { asked = wallet.spentPercent; assert.equal(ask.questId, 'read'); }
    else assert.ok(wallet.spentPercent < 80);
  }
  assert.ok(asked >= 80);
});

test('questions keep 45 minutes distance across all agents', () => {
  const g = game({
    quests: [quest('Walk'), quest('Read')],
    subscriptions: [{ name: 'A', agents: ['a'], allowance: 0 }, { name: 'B', agents: ['b'], allowance: 0 }],
    settings: { taskCosts: { small: 0 } },
  });
  assert.ok(g.start(at(MONDAY, 12, 0), { agent: 'a' }).ask);
  assert.equal(g.start(at(MONDAY, 12, 1), { agent: 'b' }).ask, null);
  assert.equal(g.start(at(MONDAY, 12, 44), { agent: 'b' }).ask, null);
  assert.ok(g.start(at(MONDAY, 12, 45), { agent: 'b' }).ask);
});

const free = { subscriptions: [{ name: 'A', allowance: 0 }], settings: { taskCosts: { small: 0 } } };

test('there is a daily maximum of questions', () => {
  const g = game({ ...free, settings: { ...free.settings, maxQuestionsPerDay: 2 } });
  const asked = [8, 10, 12, 14].map((hour) => Boolean(g.start(at(MONDAY, hour)).ask));
  assert.deepEqual(asked, [true, true, false, false]);
  assert.ok(g.start(at(MONDAY + 1, 8)).ask);
});

test('questions vary, and required quests behind schedule come first', () => {
  const g = game({ ...free, quests: [quest('Bonus', { required: false }), quest('Walk'), quest('Read')] });
  const asked = [8, 10, 12].map((hour) => g.start(at(MONDAY, hour)).ask.questId);
  assert.deepEqual(asked, ['walk', 'read', 'walk']);
});

test('no questions in quiet hours, while paused, or right after "not yet"', () => {
  const g = game(free);
  assert.equal(g.start(at(MONDAY, 0, 0)).ask, null);
  assert.equal(g.start(at(MONDAY, 5, 59)).ask, null);
  engine.pauseQuestions(g.state, at(MONDAY, 8), 60);
  assert.equal(g.start(at(MONDAY, 8, 30)).ask, null);
  engine.postponeQuest(g.config, g.state, at(MONDAY, 9), 'walk');
  assert.equal(g.start(at(MONDAY, 9, 44)).ask, null);
  assert.equal(g.start(at(MONDAY, 9, 45)).ask.questId, 'walk');
});

test('quiet hours may cross midnight', () => {
  const night = { start: '22:00', end: '07:00' };
  assert.deepEqual([21, 22, 3, 7].map((h) => engine.inWindow(night, at(MONDAY, h))), [false, true, true, false]);
});

test('existing work is never blocked, charged or asked about', () => {
  const g = game({ subscriptions: [{ name: 'A', allowance: 1 }] });
  const running = g.start(at(MONDAY), { title: 'Refactor' });
  assert.equal(g.start(at(MONDAY)).allowed, false);
  const before = structuredClone(g.state);
  const again = g.start(at(MONDAY), { title: 'Refactor' });
  assert.deepEqual([again.allowed, again.taskId, again.ask], [true, running.taskId, null]);
  const continued = g.start(at(MONDAY), { newUserRequest: false, size: 'large' });
  assert.deepEqual([continued.allowed, continued.cost, continued.ask], [true, 0, null]);
  assert.deepEqual(g.state, before);
  assert.equal(g.finish(at(MONDAY), running.taskId, 'large').status, 'finished');
});

test('finishing settles the difference but never goes below zero', () => {
  const g = game();
  const big = g.start(at(MONDAY));
  assert.equal(g.finish(at(MONDAY), big.taskId, 'large').wallet.allowanceLeft, 1);
  assert.equal(g.finish(at(MONDAY), big.taskId, 'small').status, 'already_finished');
  const over = g.start(at(MONDAY));
  assert.equal(g.finish(at(MONDAY), over.taskId, 'large').wallet.available, 0);
});

test('finishing smaller refunds earned tokens first', () => {
  const g = game({ subscriptions: [{ name: 'A', allowance: 2 }] });
  g.done(at(MONDAY), 'walk');
  const task = g.start(at(MONDAY), { size: 'large' });
  const { wallet } = g.finish(at(MONDAY), task.taskId, 'small');
  assert.deepEqual([wallet.earned, wallet.allowanceLeft], [2, 1]);
});

test('a refund does not leak into a newer window', () => {
  const g = game();
  const old = g.start(at(MONDAY, 8), { size: 'large' });
  g.start(at(MONDAY, 14), { size: 'large' });
  assert.equal(g.finish(at(MONDAY, 14), old.taskId, 'small').wallet.allowanceLeft, 1);
});

test('quests are spread over the week', () => {
  const g = game({ quests: [quest('Daily'), quest('Thrice', { timesPerWeek: 3 }), quest('Once', { timesPerWeek: 1 })] });
  const due = (day) => g.progress(at(day)).filter((q) => q.status === 'due').map((q) => q.id);
  assert.deepEqual(due(MONDAY), ['daily']);
  assert.deepEqual(due(MONDAY + 1), ['daily', 'thrice']);
  assert.deepEqual(due(MONDAY + 3), ['daily', 'thrice', 'once']);
});

test('a quest pays once a day and up to its weekly target', () => {
  const g = game({ quests: [quest('Workout', { timesPerWeek: 2 }), quest('Dishes', { timesPerWeek: 14 })] });
  assert.equal(g.done(at(MONDAY), 'workout').status, 'completed');
  assert.equal(g.done(at(MONDAY), 'workout').status, 'done_today');
  assert.equal(g.done(at(MONDAY + 1), 'workout').status, 'completed');
  assert.equal(g.done(at(MONDAY + 2), 'workout').status, 'week_complete');
  assert.deepEqual([1, 2, 3].map(() => g.done(at(MONDAY), 'dishes').status), ['completed', 'completed', 'done_today']);
  assert.equal(g.done(at(MONDAY + 7), 'workout').status, 'completed');
});

test('photo quests need a photo, and each photo counts once', () => {
  const g = game({ quests: [quest('Gym', { proof: 'photo' })] });
  assert.equal(g.done(at(MONDAY), 'gym').status, 'proof_required');
  assert.equal(g.state.earned, 0);
  const proof = { file: 'a.jpg', sha256: 'abc' };
  assert.equal(g.done(at(MONDAY), 'gym', { proof }).status, 'completed');
  assert.throws(() => g.done(at(MONDAY + 1), 'gym', { proof }), /already used/);
});

test('undo takes the tokens back', () => {
  const g = game();
  const { completionId } = g.done(at(MONDAY), 'walk');
  engine.undoCompletion(g.state, completionId);
  assert.equal(g.state.earned, 0);
  assert.equal(g.done(at(MONDAY), 'walk').status, 'completed');
  assert.throws(() => engine.undoCompletion(g.state, completionId), /Nothing to undo/);
});

test('the weekly goal makes AI free until Monday, bonus quests do not matter', () => {
  const g = game({ quests: [quest('Clean', { timesPerWeek: 1 }), quest('Extra', { required: false })] });
  g.done(at(MONDAY), 'clean');
  for (let i = 0; i < 10; i += 1) {
    const result = g.start(at(SUNDAY), { size: 'large' });
    assert.deepEqual([result.coveredBy, result.cost, result.ask], ['weekly_goal', 0, null]);
  }
  assert.equal(g.start(at(SUNDAY + 1)).coveredBy, 'tokens');
});

test('force skip covers the next task or a period, without questions', () => {
  const g = game({ subscriptions: [{ name: 'A', allowance: 0 }] });
  engine.forceSkip(g.state, at(MONDAY));
  assert.equal(g.start(at(MONDAY)).coveredBy, 'force_skip');
  assert.equal(g.start(at(MONDAY)).allowed, false);
  engine.forceSkip(g.state, at(MONDAY), { mode: 'hours', hours: 2 });
  assert.equal(g.start(at(MONDAY, 13), { size: 'large' }).coveredBy, 'force_skip');
  assert.equal(g.start(at(MONDAY, 14)).allowed, false);
  assert.equal(engine.getStatus(g.config, g.state, at(MONDAY, 14)).skipsThisWeek, 2);
  assert.throws(() => engine.forceSkip(g.state, 0, { mode: 'hours', hours: 25 }), engine.RuleError);
});

test('a refusal lists quests that would help', () => {
  const g = game({ subscriptions: [{ name: 'A', allowance: 0 }], quests: [quest('Later', { timesPerWeek: 1 }), quest('Walk')] });
  const result = g.start(at(MONDAY));
  assert.equal(result.allowed, false);
  assert.deepEqual(result.suggestedQuests.map((q) => q.id), ['walk', 'later']);
});

test('a quest with time windows is asked about only inside them', () => {
  const windows = [{ start: '11:30', end: '13:30' }, { start: '15:30', end: '17:00' }];
  const g = game({ ...free, quests: [quest('Dogs', { windows })], settings: { ...free.settings, maxQuestionsPerDay: 50 } });
  const asked = [[10, 0], [11, 30], [14, 0], [15, 30], [17, 0]].map(([h, m]) => Boolean(g.start(at(MONDAY, h, m)).ask));
  assert.deepEqual(asked, [false, true, false, true, false]);
  assert.equal(g.done(at(MONDAY, 20), 'dogs').status, 'completed');
});

test('an open time window goes before quests that can wait', () => {
  const g = game({ ...free, quests: [quest('Dishes'), quest('Bed', { windows: [{ start: '06:00', end: '11:00' }] })] });
  assert.equal(g.start(at(MONDAY, 8)).ask.questId, 'bed');
});

test('a quest can count for several weeks', () => {
  const g = game({ quests: [quest('Sheets', { timesPerWeek: 1, everyWeeks: 2 })] });
  const mondays = [0, 1, 2, 3].map((week) => at(MONDAY + week * 7));
  const first = g.progress(mondays[0])[0].mayWait ? 0 : 1; // the period may begin a week later
  const status = (day) => g.progress(at(MONDAY + first * 7 + day))[0].status;
  assert.deepEqual([0, 5, 6, 13].map(status), ['upcoming', 'upcoming', 'due', 'due']);
  assert.equal(g.done(mondays[first], 'sheets').status, 'completed');
  assert.deepEqual([7, 13, 14].map(status), ['week_complete', 'week_complete', 'upcoming']);
});

test('a quest of several weeks blocks the weekly goal only in its last week', () => {
  const g = game({ quests: [quest('Sheets', { timesPerWeek: 1, everyWeeks: 2 })] });
  const met = [0, 7].map((day) => engine.weeklyGoalMet(g.progress(at(MONDAY + day))));
  assert.deepEqual([...met].sort(), [false, true]);
});

test('periods stay aligned when the clock changes', () => {
  const g = game({ quests: [quest('Sheets', { timesPerWeek: 1, everyWeeks: 2 })] });
  for (let day = 0; day < 400; day += 1) {
    const [noon, night] = [at(MONDAY + day), at(MONDAY + day, 0, 1)].map((now) => g.progress(now)[0].mayWait);
    assert.equal(noon, night);
    assert.equal(noon, g.progress(at(MONDAY + day + 14))[0].mayWait);
  }
});

test('the status tells when, by whom and what was asked last', () => {
  const g = game(free);
  const last = () => engine.getStatus(g.config, g.state, at(MONDAY, 13)).lastAsk;
  assert.equal(last(), null);
  g.start(at(MONDAY), { agent: 'Codex' });
  assert.deepEqual(last(), { at: new Date(at(MONDAY)).toISOString(), questId: 'walk', name: 'Walk', askedBy: 'Codex', answer: null });
  engine.postponeQuest(g.config, g.state, at(MONDAY), 'walk');
  assert.equal(last().answer, 'not_yet');
  g.done(at(MONDAY), 'walk');
  assert.equal(last().answer, 'done');
  assert.equal(engine.getStatus(g.config, g.state, at(MONDAY, 12, 10)).nextAskNotBefore, new Date(at(MONDAY, 12, 45)).toISOString());
});

test('real plan usage is stored per subscription, old reports do not win', () => {
  const g = game();
  const report = (now, usedPercent, extra) => engine.reportUsage(g.config, g.state, now, {
    agent: 'Claude Code', windows: [{ minutes: 300, usedPercent, resetsAt: at(MONDAY, 15) }], ...extra,
  });
  const usage = (now) => engine.getStatus(g.config, g.state, now).subscriptions[0].realUsage;
  assert.equal(usage(at(MONDAY)), null);
  assert.equal(report(at(MONDAY), 42.04).status, 'saved');
  report(at(MONDAY, 13), 10); // an idle session repeats an old number
  assert.equal(usage(at(MONDAY, 13)).windows[0].usedPercent, 42);
  assert.equal(usage(at(MONDAY, 16)).windows[0].usedPercent, null);
  report(at(MONDAY, 16), 3, { windows: [{ minutes: 300, usedPercent: 3, resetsAt: at(MONDAY, 20) }] });
  report(at(MONDAY, 16), 99);
  assert.equal(usage(at(MONDAY, 16)).windows[0].usedPercent, 3);
  assert.throws(() => report(at(MONDAY), 5, { at: at(MONDAY, 14) }), /in the past/);
  assert.throws(() => report(at(MONDAY), Number.NaN), /percentage/);
});

test('invalid configuration is rejected with a clear message', () => {
  const bad = (input, pattern) => assert.throws(() => engine.normalizeConfig(input), pattern);
  bad({}, /quests must be a list/);
  bad({ quests: [quest('')] }, /must not be empty/);
  bad({ quests: [quest('A'), quest('a')] }, /share the same id/);
  bad({ quests: [quest('A', { timesPerWeek: 0 })] }, /timesPerWeek/);
  bad({ quests: [quest('A', { proof: 'video' })] }, /proof/);
  bad({ quests: [], settings: { quietHours: { start: '24:00' } } }, /quietHours/);
  bad({ quests: [quest('A', { windows: [{ start: '9' }] })] }, /time window/);
  bad({ quests: [quest('A', { everyWeeks: 0 })] }, /everyWeeks/);
  bad({ quests: [], subscriptions: [{ name: 'A', resetHours: 0 }] }, /resetHours/);
});

test('saving changes only the given fields', () => {
  const { config } = game();
  engine.saveQuest(config, { id: 'walk', proof: 'photo' });
  assert.deepEqual([config.quests[0].name, config.quests[0].proof, config.quests[0].timesPerWeek], ['Walk', 'photo', 7]);
  assert.equal(engine.saveQuest(config, { name: 'Swim' }).status, 'created');
  assert.equal(engine.removeQuest(config, 'swim').status, 'removed');
  assert.equal(engine.saveSubscription(config, { id: 'claude-max', allowance: 9 }).subscription.resetHours, 5);
});

test('the documented example plays out as described', async () => {
  const { readFile } = await import('node:fs/promises');
  const example = JSON.parse(await readFile(new URL('../examples/config.json', import.meta.url), 'utf8'));
  assert.deepEqual(engine.normalizeConfig(example), example);
  const g = game(example);
  const large = g.start(at(MONDAY, 10), { size: 'large' });
  assert.equal(large.ask.questId, 'walk');
  engine.postponeQuest(g.config, g.state, at(MONDAY, 10), 'walk');
  const codex = g.start(at(MONDAY, 10, 20), { agent: 'Codex' });
  assert.deepEqual([codex.wallet.allowanceLeft, codex.ask], [1, null]);
  assert.equal(g.start(at(MONDAY, 11, 30), { size: 'large' }).allowed, false);
  assert.equal(g.done(at(MONDAY, 11, 45), 'walk').status, 'completed');
  assert.equal(g.done(at(MONDAY, 13), 'workout', { proof: { file: 'a.jpg', sha256: 'a' } }).earned, 7);
  assert.equal(g.start(at(MONDAY, 13), { size: 'large' }).allowed, true);
});
