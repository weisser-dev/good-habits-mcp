import * as engine from './engine.js';
import { PRESETS } from './presets.js';

const MINUTE = 60_000;
const $ = (id) => document.getElementById(id);
const config = engine.normalizeConfig({
  quests: PRESETS['new-year'].quests.filter((q) => ['walk', 'workout', 'tidy'].includes(q.id)),
  subscriptions: [{ name: 'Claude Max', agents: ['Agent'], allowance: 5, resetHours: 5 }],
});
const state = engine.newState();
const TASKS = {
  small: ['Fix the typo in the footer', 'Explain this stack trace', 'Rename that function', 'Update the changelog'],
  large: ['Rewrite it in Rust', 'Build a dashboard for my dashboards', 'Add multiplayer', 'Redesign the landing page again'],
};

const monday = new Date(engine.weekStart(Date.now()));
let now = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 10).getTime();
let count = 0;

function say(text, className = '') {
  $('log').append(Object.assign(document.createElement('li'), { textContent: text, className }));
  while ($('log').children.length > 40) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
}

function purse(label, full, total = full) {
  const row = Object.assign(document.createElement('div'), { className: 'purse' });
  row.append(Object.assign(document.createElement('b'), { textContent: `${label}: ${full}` }));
  for (let i = 0; i < Math.min(total, 14); i += 1) {
    row.append(Object.assign(document.createElement('span'), { className: i < full ? 'coin' : 'coin spent' }));
  }
  return row;
}

function render() {
  engine.tick(config, state, now);
  const status = engine.getStatus(config, state, now);
  const [plan] = status.subscriptions;
  $('clock').textContent = new Date(now).toLocaleString('en', { weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false });
  $('wallet').replaceChildren(purse(plan.name, plan.allowanceLeft, plan.allowance), purse('Earned', status.earned));
  $('quests').replaceChildren(...status.quests.map((quest) => {
    const button = Object.assign(document.createElement('button'), {
      className: 'quiet',
      textContent: `${quest.name} +${quest.tokens} (${quest.done}/${quest.timesPerWeek})`,
      disabled: ['done_today', 'week_complete'].includes(quest.status),
    });
    button.onclick = () => {
      now += quest.minutes * MINUTE;
      engine.tick(config, state, now);
      const result = engine.completeQuest(config, state, now, quest.id);
      say(`${quest.name}: done, ${result.tokensEarned} tokens earned.`);
      render();
    };
    return button;
  }));
}

for (const button of document.querySelectorAll('[data-task]')) {
  button.onclick = () => {
    const size = button.dataset.task;
    const title = TASKS[size][count % 4];
    count += 1;
    now += 20 * MINUTE;
    engine.tick(config, state, now);
    say(`You: ${title}`, 'you');
    const result = engine.startTask(config, state, now, { title: `${title} ${count}`, size, agent: 'Agent' });
    if (!result.allowed) {
      const names = result.suggestedQuests.map((q) => q.name.toLowerCase()).join(', or ');
      say(`Agent: You are out of tokens for this one. ${names ? `How about this first: ${names}?` : 'Rest well, or force a skip.'}`);
    } else {
      if (result.ask) say(`Agent: ${result.ask.question}`, 'ask');
      const why = { weekly_goal: 'Weekly goal met, this one is free.', force_skip: 'Skipped, this one is free.' };
      say(`Agent: ${why[result.coveredBy] ?? `On it. That costs ${result.cost}.`}`);
      engine.finishTask(config, state, now, result.taskId);
    }
    render();
  };
}

$('skip').onclick = () => {
  engine.forceSkip(state, now);
  say('You pressed Force skip. The next task is free.');
  render();
};

$('tomorrow').onclick = () => {
  const d = new Date(now);
  now = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 10).getTime();
  say('A new day. Your plan has reset.');
  render();
};

say('Agent: Good morning! What are we building?');
render();
