import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as engine from './engine.js';
import { baseUrl } from './store.js';
import { VERSION } from './version.js';

export const INSTRUCTIONS = `Good Habits keeps the user's real life going while they work with AI. Real-world quests (a walk, sport, chores) earn tokens; new AI tasks spend them. All agents and sessions of the user share one state, so the server decides when a question is due. You never decide that yourself.

When the user gives you a NEW task:
1. Call start_task once, before you begin.
2. If "ask" is set, ask the user exactly that one question in their language, then call report_quest with their answer. If "ask" is null or missing, do not bring up quests. Never invent an answer.
3. If "allowed" is false, do not begin the new task. Say so kindly in one or two sentences, offer the suggested quests and give the dashboard link, where the user can also press Force skip.
4. When the task is complete, call finish_task.

Never interrupt existing work, whatever the token balance says:
- Always bring a task you have begun to its full completion. Do not check the balance in between.
- Do not call start_task for follow-ups, corrections or answers within the same task, resumed sessions, scheduled or background runs, or subagents. If you are unsure, pass newUserRequest: false.

Judge size by the work, not by the wording: small = a question or quick fix, medium = a normal change, large = a feature or long autonomous run.
Only a human may force a skip, upload proof or decide that a quest is done. Change quests, subscriptions or settings only when the user asks you to. If this server is unreachable, carry on with the user's work.`;

const size = z.enum(engine.SIZES);
const defined = (input) => Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));

export function createMcpServer(store) {
  const server = new McpServer({ name: 'good-habits', version: VERSION }, { instructions: INSTRUCTIONS });

  const tool = (name, { readOnly = false, ...definition }, action) => server.registerTool(
    name,
    { ...definition, annotations: { readOnlyHint: readOnly, openWorldHint: false } },
    async (input) => {
      try {
        const result = await store.transact((config, state, now) => action(config, state, now, input));
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    },
  );

  tool('get_status', {
    title: 'Token balance and quests',
    description: 'When the user was last asked and what they answered (lastAsk), quest tokens and real plan usage per AI subscription (realUsage, null if no client reports it), task costs, progress of every quest this week and running tasks. Read-only; use start_task to begin work.',
    inputSchema: {},
    readOnly: true,
  }, (config, state, now) => ({ ...engine.getStatus(config, state, now), dashboard: baseUrl(config) }));

  tool('start_task', {
    title: 'Start a new task',
    description: 'Call once before beginning each new user task. Spends tokens, says whether you may begin, and may return one question to ask the user.',
    inputSchema: {
      title: z.string().describe('Short name of the task, no sensitive details'),
      size: size.default('medium').describe('small = quick answer or fix, medium = normal change, large = feature or long run'),
      newUserRequest: z.boolean().default(true).describe('false for anything that continues existing work: always allowed, free, no question'),
      agent: z.string().optional().describe('Your name, e.g. "Claude Code" or "Codex"'),
      subscription: z.string().optional().describe('Id of the AI plan you run on, only if the automatic match by agent name is wrong'),
    },
  }, (config, state, now, input) => {
    const agent = input.agent || server.server.getClientVersion()?.name || 'agent';
    const result = engine.startTask(config, state, now, { ...input, agent });
    if (result.coveredBy === 'setup_pending') {
      result.hint = 'Not set up yet, so nothing is enforced. After finishing the task, offer once to set it up: the user names their AI subscriptions (save_subscription) and quests (save_quest), or uses the setup page.';
      result.setupPage = `${baseUrl(config)}/setup`;
    }
    if (!result.allowed) result.dashboard = baseUrl(config);
    return result;
  });

  tool('finish_task', {
    title: 'Finish a task',
    description: 'Call when an allowed task is complete. Pass actualSize if it turned out bigger or smaller; the difference is settled, never below zero.',
    inputSchema: { taskId: z.string(), actualSize: size.optional() },
  }, (config, state, now, { taskId, actualSize }) => engine.finishTask(config, state, now, taskId, actualSize));

  tool('report_quest', {
    title: "Record the user's answer about a quest",
    description: 'Record what the user told you: done or not yet. Quests with photo proof return a link where the user uploads the photo.',
    inputSchema: { questId: z.string(), done: z.boolean().describe('true only if the user said so') },
  }, (config, state, now, { questId, done }) => {
    if (!done) {
      return {
        ...engine.postponeQuest(config, state, now, questId),
        hint: 'Continue with the task. Do not remind the user yourself; a later new task may ask again.',
      };
    }
    const result = engine.completeQuest(config, state, now, questId, { via: 'mcp' });
    if (result.status === 'proof_required') result.uploadPage = `${baseUrl(config)}/?proof=${questId}`;
    return result;
  });

  tool('pause_questions', {
    title: 'Pause quest questions',
    description: 'On user request only: no quest questions for a while, e.g. during a game or a meeting. Tokens still count. 0 resumes.',
    inputSchema: { minutes: z.number().int().min(0).max(1440) },
  }, (config, state, now, { minutes }) => engine.pauseQuestions(state, now, minutes));

  tool('save_quest', {
    title: 'Create or change a quest',
    description: 'On user request only. Without a known id a new quest is created; for an existing quest pass its id and only the fields to change.',
    inputSchema: {
      id: z.string().optional().describe('Id of an existing quest; derived from the name for new ones'),
      name: z.string().optional().describe('Needed for new quests'),
      question: z.string().optional().describe('Yes/no question to ask the user, e.g. "Have you been outside today?"'),
      timesPerWeek: z.number().int().min(1).max(21).optional(),
      everyWeeks: z.number().int().min(1).max(12).optional().describe('Count timesPerWeek for this many weeks instead of one: 1 time with everyWeeks 2 = every other week'),
      windows: z.array(z.object({ start: z.string(), end: z.string() })).max(6).optional().describe('Ask only in these daily time windows, 24h HH:MM, e.g. [{"start":"06:00","end":"11:00"}]. Empty = any time'),
      minutes: z.number().int().min(1).max(600).optional().describe('Rough duration'),
      tokens: z.number().int().min(1).max(20).optional().describe('Reward per completion'),
      required: z.boolean().optional().describe('Required quests are asked about and count towards the weekly goal; others are a bonus'),
      proof: z.enum(['none', 'photo']).optional(),
    },
  }, (config, state, now, input) => engine.saveQuest(config, defined(input)));

  tool('remove_quest', {
    title: 'Remove a quest',
    description: 'On user request only.',
    inputSchema: { questId: z.string() },
  }, (config, state, now, { questId }) => engine.removeQuest(config, questId));

  tool('save_subscription', {
    title: 'Add or change an AI subscription',
    description: 'On user request only. Describes a plan the user has, e.g. Claude Max or Codex Plus: which agents run on it, how many quest tokens it includes and how often those reset. For an existing one pass its id and only the fields to change.',
    inputSchema: {
      id: z.string().optional(),
      name: z.string().optional().describe('Needed for new ones, e.g. "Claude Max"'),
      agents: z.array(z.string()).optional().describe('Names of the agents on this plan, e.g. ["Claude Code"]'),
      allowance: z.number().int().min(0).max(100).optional().describe('Quest tokens included per reset window'),
      resetHours: z.number().int().min(1).max(744).optional().describe('Length of the reset window, e.g. 5, 24 or 168'),
    },
  }, (config, state, now, input) => engine.saveSubscription(config, defined(input)));

  tool('remove_subscription', {
    title: 'Remove an AI subscription',
    description: 'On user request only.',
    inputSchema: { subscriptionId: z.string() },
  }, (config, state, now, { subscriptionId }) => engine.removeSubscription(config, subscriptionId));

  tool('update_settings', {
    title: 'Change the rules',
    description: 'On user request only. Pass only the settings to change.',
    inputSchema: {
      taskCosts: z.object({ small: z.number().int(), medium: z.number().int(), large: z.number().int() }).partial().optional(),
      askCooldownMinutes: z.number().int().optional().describe('Minimum gap between two questions, across all sessions'),
      maxQuestionsPerDay: z.number().int().optional().describe('Upper limit across all sessions'),
      askWhenSpentPercent: z.number().int().optional().describe('Offer a new quest only after this share of the tokens is spent'),
      snoozeMinutes: z.number().int().optional().describe('Wait after "not yet"'),
      quietHours: z.object({ start: z.string(), end: z.string() }).optional().describe('No questions in this window, 24h HH:MM'),
      proofRetentionDays: z.number().int().optional(),
    },
  }, (config, state, now, input) => {
    const changes = defined(input);
    config.settings = engine.normalizeSettings({
      ...config.settings, ...changes, taskCosts: { ...config.settings.taskCosts, ...changes.taskCosts },
    });
    return { status: 'updated', settings: config.settings };
  });

  server.registerPrompt('setup', {
    title: 'Set up Real Life Quests',
    description: 'Name your AI plans, pick quests, how often per week, and which need a photo',
  }, () => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Help me set up my Real Life Quests. Call get_status to see the current list. Then ask me, one topic at a time: which AI subscriptions I have (e.g. Claude Max, Codex Plus), which agents run on each, how many tokens each should include and when they reset; which habits or New Year's resolutions matter to me, how often per week is realistic, which are required and which are a bonus, and which need a photo as proof. Suggest small, achievable targets. Show me the final list, and after I agree save it with save_subscription, save_quest and remove_quest.`,
      },
    }],
  }));

  return server;
}
