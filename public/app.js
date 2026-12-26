const $ = (id) => document.getElementById(id);
const wantedProof = new URLSearchParams(location.search).get('proof');
const LABELS = { due: 'Due', upcoming: 'On track', done_today: 'Done for today', week_complete: 'Done this week' };

function el(tag, attributes = {}, ...children) {
  const node = Object.assign(document.createElement(tag), attributes);
  node.append(...children.filter((child) => child !== null));
  return node;
}

let messageTimer;
function say(text, isError = false) {
  $('message').textContent = text;
  $('message').className = isError ? 'error' : '';
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { $('message').textContent = ''; }, 6000);
}

async function call(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

/** Runs a user action, reports the outcome and refreshes the page. */
async function act(button, action) {
  button.disabled = true;
  try {
    say(await action());
    await refresh();
  } catch (error) {
    say(error.message || 'The server is not reachable', true);
  } finally {
    button.disabled = false;
  }
}

const post = (path, body) => call(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
});
const reward = (result) => (result.status === 'completed'
  ? `Nice! ${result.tokensEarned} tokens earned.`
  : 'That one is already done. Enjoy the rest.');

/** Re-encoding shrinks the photo and drops metadata such as the location. */
async function shrink(file) {
  try {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? file), 'image/jpeg', 0.85));
  } catch {
    return file;
  }
}

function coins(available, total) {
  const shown = Math.min(Math.max(available, total), 30);
  return Array.from({ length: shown }, (_, i) => el('span', { className: i < available ? 'coin' : 'coin spent' }));
}

function questAction(quest) {
  if (['done_today', 'week_complete'].includes(quest.status)) return el('span', { className: 'soft', textContent: `✓ ${LABELS[quest.status]}` });
  const path = `/api/quests/${encodeURIComponent(quest.id)}`;
  if (quest.proof === 'none') {
    const button = el('button', { textContent: 'Done', ariaLabel: `Done: ${quest.name}` });
    button.onclick = () => act(button, async () => reward(await post(`${path}/complete`)));
    return button;
  }
  const input = el('input', { type: 'file', accept: 'image/*', ariaLabel: `Add photo: ${quest.name}` });
  input.onchange = () => input.files[0] && act(input, async () => {
    say('Uploading…');
    return reward(await call(`${path}/proof`, { method: 'POST', body: await shrink(input.files[0]) }));
  });
  return el('span', { className: 'button photo' }, 'Add photo', input);
}

function questRow(quest) {
  const week = Array.from({ length: quest.timesPerWeek }, (_, i) => el('i', { className: i < quest.done ? 'on' : '' }));
  const finished = ['done_today', 'week_complete'].includes(quest.status);
  const details = [
    finished ? null : LABELS[quest.status], `${quest.done} of ${quest.timesPerWeek}`,
    finished ? null : `${quest.minutes} min`, finished ? null : `earns ${quest.tokens}`, quest.required ? null : 'bonus',
  ].filter(Boolean).join(' · ');
  return el('li', { className: `quest${finished ? ' finished' : ''}${quest.id === wantedProof && !finished ? ' asked' : ''}` },
    el('div', {}, el('strong', { textContent: quest.name }), el('div', { className: 'soft small', textContent: details }),
      el('div', { className: 'week', ariaHidden: 'true' }, ...week)),
    questAction(quest));
}

function planRow(plan) {
  const reset = plan.resetsAt ? `resets ${new Date(plan.resetsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'full window';
  return el('div', { className: 'plan' },
    el('strong', { textContent: plan.name }),
    el('div', { className: 'coins', ariaHidden: 'true' }, ...coins(plan.allowanceLeft, plan.allowance)),
    el('div', { className: 'soft small', textContent: `${plan.allowanceLeft} of ${plan.allowance} included tokens left, ${reset}` }));
}

function render(status) {
  $('earned').textContent = status.weeklyGoalMet
    ? 'Weekly goal met. AI is free until Monday.'
    : `${status.earned} earned ${status.earned === 1 ? 'token' : 'tokens'}`;
  $('coins').replaceChildren(...coins(status.earned, 0));
  const { small, medium, large } = status.taskCosts;
  if (status.setupDone) $('summary').textContent = `Shared by all your agents. A small task costs ${small}, medium ${medium}, large ${large}.`;
  else $('summary').replaceChildren('Nothing is enforced yet. ', el('a', { href: '/setup', textContent: 'Add your AI subscriptions' }), ' to start.');
  $('plans').replaceChildren(...status.subscriptions.map(planRow));

  const order = ['due', 'upcoming', 'done_today', 'week_complete'];
  const quests = [...status.quests].sort((a, b) => (b.id === wantedProof) - (a.id === wantedProof) || order.indexOf(a.status) - order.indexOf(b.status));
  $('quests').replaceChildren(...quests.map(questRow));

  const skip = status.forceSkip;
  const count = status.skipsThisWeek;
  const used = `Used ${count} ${count === 1 ? 'time' : 'times'} this week.`;
  if (!skip) $('skip-state').textContent = `Running work is never interrupted. Skip if a new task cannot wait. ${used}`;
  else $('skip-state').textContent = `${skip.until ? `Skip active until ${new Date(skip.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : 'Your next task is free.'} ${used}`;
  $('skip-buttons').hidden = Boolean(skip);
  $('skip-cancel').hidden = !skip;

  $('running-section').hidden = !status.runningTasks.length;
  $('running').replaceChildren(...status.runningTasks.map((task) => el('li', {},
    el('span', { textContent: task.title }), el('span', { className: 'soft small', textContent: `${task.agent} · ${task.size}` }))));
  $('recent-section').hidden = !status.recent.length;
  $('recent').replaceChildren(...status.recent.map((entry) => {
    const undo = el('button', { className: 'quiet', textContent: 'Undo', ariaLabel: `Undo ${entry.name}` });
    undo.onclick = () => act(undo, async () => { await post(`/api/completions/${entry.id}/undo`); return 'Undone.'; });
    const when = new Date(entry.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    return el('li', {}, el('span', {}, entry.name, el('span', { className: 'soft small', textContent: ` ${when}` }),
      entry.photo ? ' ' : null, entry.photo ? el('a', { href: `/proofs/${entry.photo}`, target: '_blank', textContent: 'photo' }) : null), undo);
  }));
}

async function refresh() {
  render(await call('/api/status'));
}

$('skip-buttons').onclick = ({ target }) => {
  const { skip, hours } = target.dataset;
  if (skip) act(target, async () => { await post('/api/skip', { mode: skip, hours: Number(hours) || undefined }); return 'Skip active. Good luck with the project!'; });
};
$('skip-cancel').firstElementChild.onclick = ({ target }) => act(target, async () => { await call('/api/skip', { method: 'DELETE' }); return 'Skip cancelled.'; });

const quietRefresh = () => refresh().catch((error) => say(error.message || 'The server is not reachable', true));
quietRefresh();
document.addEventListener('visibilitychange', () => { if (!document.hidden) quietRefresh(); });
setInterval(() => { if (!document.hidden) quietRefresh(); }, 30_000);
