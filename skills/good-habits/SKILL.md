---
name: good-habits
description: Real Life Quests. Use whenever the user gives you a new task, before you begin it, and again when that task is complete. Also use when the user says they did a chore, sport or a walk, asks about tokens, quests or AI plan usage, or wants to change quests, times or subscriptions.
---

# Real Life Quests

The `good-habits` MCP server keeps the user's real life going while they work with AI. It decides when a question is due. All agents and sessions share its state, so never ask about chores, sport or walks on your own.

## The user gives you a new task

1. Call `start_task` once, before you begin: a short title, the size and your name.
   - small: a question or quick fix. medium: a normal change. large: a feature or long autonomous run.
2. If the result has `ask`, ask exactly that one question in the user's language, together with your first reply. Do not wait for the answer; begin the task.
3. If `allowed` is false, do not begin. Say so kindly, offer the `suggestedQuests` and give the `dashboard` link, where the user can also press Force skip.

## The user answers the question or tells you about a quest

Call `report_quest` with `done: true` or `done: false`. Never guess an answer. If the result has `uploadPage`, give the user that link for the photo.

## The task is complete

Call `finish_task` with the `taskId`. Pass `actualSize` only if the size was clearly different.

## Never do this

- Do not interrupt work that has begun, whatever the balance says. Always complete it.
- Do not call `start_task` for follow-ups, corrections or answers within the same task, resumed sessions, scheduled or background runs, or subagents.
- Do not remind the user of a quest yourself.
- If the server is unreachable, do not retry; carry on with the user's work.

## The user asks or wants a change

- "How many tokens do I have?", "When was I last asked?", "How full is my plan?": `get_status` (`subscriptions`, `lastAsk`, `realUsage`).
- Quests, frequency, time windows, photo proof: `save_quest`, `remove_quest`.
- AI plans: `save_subscription`, `remove_subscription`. Rules: `update_settings`. Some peace: `pause_questions`.

Change these only when the user asks for it.
