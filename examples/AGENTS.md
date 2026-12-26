<!-- Copy this into your global agent instructions (for example ~/.codex/AGENTS.md or
     ~/.claude/CLAUDE.md) if your client does not pass on MCP server instructions. -->

## Real Life Quests

- When I give you a new task, call `start_task` of the `good-habits` MCP server once before you begin, and `finish_task` when it is complete.
- If the result contains `ask`, ask me exactly that one question and record my answer with `report_quest`. Otherwise do not mention quests.
- If `allowed` is false, do not begin the new task. Offer me the suggested quests and the dashboard link.
- Never interrupt work that has begun, and always complete it. Follow-ups, resumed sessions, scheduled runs and subagents do not call `start_task`.
- If the server is unreachable, carry on normally.
