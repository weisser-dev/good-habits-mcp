# Example: a developer's first January week

[config.json](config.json) is a complete setup for someone with Claude Max and Codex Plus. Copy it to `~/.good-habits/config.json`, or build your own with `good-habits init`.

**Monday, 10:00.** Claude Code gets a large task. It costs 4 of the 5 tokens included in Claude Max. That is exactly 80% spent, so the agent asks one question: *"Have you been outside for a 10-minute walk today?"* You say "not yet". The task begins anyway.

**Monday, 10:20.** Codex gets a small task in another window. It runs on its own subscription, with 1 of 2 tokens left afterwards. No question: the last one was 20 minutes ago, and all agents know that.

**Monday, 11:00.** Claude Code is still busy with the large task. It turns out bigger than expected and is completed all the same. Nobody asks anything in between.

**Monday, 11:30.** You want Claude Code to begin another large task, but there is 1 token left in the window. The agent declines and suggests the walk. You go outside, say so, and have 3 tokens. The gym adds 5 more, after you upload a photo on the dashboard. Now the task can begin, and Codex could use the earned tokens as well.

**Thursday, 22:00.** Production is down and the tokens are gone. You press **Force skip** and choose 2 hours. No questions, no costs.

**Saturday.** All required quests of the week are done. AI tasks are free until Monday.

[AGENTS.md](AGENTS.md) contains the instructions for clients that do not pass on those of the MCP server.
