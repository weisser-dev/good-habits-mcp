const quest = (id, name, question, timesPerWeek, minutes, tokens, extra = {}) =>
  ({ id, name, question, timesPerWeek, everyWeeks: 1, windows: [], minutes, tokens, required: true, proof: 'none', ...extra });

const walk = quest('walk', 'Take a walk', 'Have you been outside for a 10-minute walk today?', 7, 10, 2);
const workout = quest('workout', 'Work out', 'Have you worked out today?', 3, 30, 4);
const trash = quest('trash', 'Take out the trash', 'Have you taken out the trash today?', 2, 5, 1);
const laundry = quest('laundry', 'Wash a load of laundry', 'Have you washed a load of laundry today?', 2, 15, 2);
const dishes = quest('dishes', 'Do the dishes', 'Have you taken care of the dishes today?', 5, 10, 1);

export const PRESETS = {
  balanced: {
    description: 'A walk every day, some exercise and the basic chores',
    quests: [
      walk, workout, dishes, trash, laundry,
      quest('friend', 'Call or meet a friend', 'Have you talked to a friend today?', 1, 20, 3, { required: false }),
    ],
  },
  'new-year': {
    description: "The classic New Year's resolutions, in realistic portions",
    quests: [
      walk, workout,
      quest('read', 'Read a book', 'Have you read a few pages of a book today?', 4, 20, 2),
      quest('cook', 'Cook a real meal', 'Have you cooked a real meal today?', 3, 40, 3),
      quest('tidy', 'Tidy up for 10 minutes', 'Have you tidied up for 10 minutes today?', 4, 10, 1),
      quest('friend', 'Call or meet a friend', 'Have you talked to a friend today?', 1, 20, 3, { required: false }),
    ],
  },
  household: {
    description: 'Only chores, for homes that have been waiting for you',
    quests: [
      trash, laundry, dishes,
      quest('fold', 'Put the laundry away', 'Have you put the clean laundry away today?', 2, 15, 2),
      quest('litter-box', 'Clean the litter box', 'Have you cleaned the litter box today?', 7, 5, 1),
      quest('bathroom', 'Clean the bathroom', 'Have you cleaned the bathroom today?', 1, 30, 4),
      quest('towels', 'Wash the towels', 'Have you washed the towels today?', 1, 10, 2),
      quest('bed', 'Change the bed sheets', 'Have you changed the bed sheets today?', 1, 10, 2),
    ],
  },
};

// Starting points, not the providers' real limits: those change often and differ
// by region and model. Everything here can be edited during setup.
const plan = (id, name, agents, allowance, resetHours) => ({ id, name, agents, allowance, resetHours });
const CLAUDE = ['Claude Code', 'Claude'];
const OPENAI = ['Codex', 'ChatGPT'];

export const PLANS = [
  plan('claude-pro', 'Claude Pro', CLAUDE, 2, 5),
  plan('claude-max', 'Claude Max', CLAUDE, 5, 5),
  plan('codex-plus', 'Codex (ChatGPT Plus)', OPENAI, 2, 5),
  plan('codex-pro', 'Codex (ChatGPT Pro)', OPENAI, 5, 5),
  plan('gemini', 'Gemini', ['Gemini'], 3, 24),
  plan('copilot', 'GitHub Copilot', ['Copilot'], 3, 24),
  plan('cursor', 'Cursor', ['Cursor'], 3, 24),
  plan('api', 'Pay-as-you-go API', ['API'], 3, 24),
];
