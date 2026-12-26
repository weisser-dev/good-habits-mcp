const $ = (id) => document.getElementById(id);
let settings;

function say(text, isError = false) {
  $('message').textContent = text;
  $('message').className = isError ? 'error' : '';
}

function fill(root, values) {
  for (const input of root.querySelectorAll('input')) {
    const value = values[input.name];
    if (input.type === 'checkbox') input.checked = value === true || value === 'photo';
    else input.value = Array.isArray(value) ? value.join(', ') : value ?? '';
  }
}

function read(root) {
  return Object.fromEntries([...root.querySelectorAll('input')].map((input) => {
    if (input.type === 'checkbox') return [input.name, input.checked];
    return [input.name, input.type === 'number' ? input.valueAsNumber : input.value.trim()];
  }));
}

function add(kind, values) {
  const row = $(`${kind}-template`).content.firstElementChild.cloneNode(true);
  if (values.id) row.dataset.id = values.id;
  fill(row, values);
  row.querySelector('[data-remove]').onclick = () => row.remove();
  $(`${kind}s`).append(row);
  return row;
}

const parseWindows = (text) => text.split(',').filter((part) => part.trim()).map((part) => {
  const [start, end] = part.split('-').map((value) => value.trim());
  return { start, end };
});

const rows = (kind) => [...$(`${kind}s`).children].map((row) => ({ ...read(row), id: row.dataset.id }));

$('add-quest').onclick = () => add('quest', { timesPerWeek: 3, everyWeeks: 1, minutes: 10, tokens: 2, required: true })
  .querySelector('input').focus();

$('form').onsubmit = async (event) => {
  event.preventDefault();
  const { start, end, small, medium, large, ...rest } = read($('settings'));
  const body = {
    subscriptions: rows('subscription').map((s) => ({ ...s, agents: s.agents.split(',').map((a) => a.trim()).filter(Boolean) })),
    quests: rows('quest').map((q) => ({ ...q, question: q.question || undefined, proof: q.proof ? 'photo' : 'none', windows: parseWindows(q.windows) })),
    settings: { ...settings, ...rest, quietHours: { start, end }, taskCosts: { small, medium, large } },
  };
  $('save').disabled = true;
  try {
    const response = await fetch('/api/config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    location.href = '/';
  } catch (error) {
    say(error.message, true);
    $('save').disabled = false;
  }
};

try {
  const response = await fetch('/api/config');
  const config = await response.json();
  if (!response.ok) throw new Error(config.error);
  settings = config.settings;
  config.subscriptions.forEach((s) => add('subscription', s));
  config.quests.forEach((q) => add('quest', { ...q, windows: q.windows.map((w) => `${w.start}-${w.end}`) }));
  fill($('settings'), { ...settings, ...settings.quietHours, ...settings.taskCosts });
  $('plan').append(new Option('Choose…', ''), ...config.plans.map((p) => new Option(p.name, p.id)), new Option('Another plan', 'other'));
  $('plan').onchange = ({ target }) => {
    const used = new Set(rows('subscription').map((s) => s.id));
    const plan = config.plans.find((p) => p.id === target.value) ?? { name: '', agents: [], allowance: 3, resetHours: 24 };
    if (target.value) add('subscription', used.has(plan.id) ? { ...plan, id: undefined } : plan).querySelector('input').focus();
    target.value = '';
  };
} catch (error) {
  say(error.message, true);
}
