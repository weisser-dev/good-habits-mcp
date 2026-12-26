# GoodHabitsMCP

**Real Life Quests for you and your AI agents.** Take a walk, work out, do the dishes: every quest earns tokens, and new AI tasks spend them.

[Website and live demo](https://weisser-dev.github.io/good-habits-mcp/) · [Example setup](examples/) · [Changelog](CHANGELOG.md)

<img src="site/dashboard.png" alt="Dashboard with earned tokens, two AI subscriptions and the quests of this week" width="420">

## Why

Working with AI agents is hard to put down. There is always one more prompt, and the walk, the gym and the laundry wait until tomorrow. New Year's resolutions do not survive that for long, and a habit app is just one more thing to forget.

Your agent, on the other hand, is there every day. This project started as one rule in a developer's agent instructions: *before a new task, ask whether I did some housework today; if not, ask again in 45 minutes.* It helped, but each session asked on its own and at random. GoodHabitsMCP turns the rule into a small local server that all agents share, so the question comes at the right time, and only once.

## How it works

1. You name your AI subscriptions, your quests and how often per week you want to do them.
2. Each subscription includes some tokens per reset window. Agents spend those first, then the tokens you earned.
3. For a new task, the agent calls `start_task`. The server says whether the tokens are enough and, now and then, hands it one question for you.
4. You do a quest, tell your agent or press **Done**, and earn tokens for every agent.

The rules, all adjustable:

| Rule | Default |
| --- | --- |
| Existing work | Never blocked, charged or interrupted. A task that has begun is always completed. |
| When a quest is offered | Only with a new request from you, after 80% of your tokens are spent |
| Gap between questions | 45 minutes, across all agents and sessions |
| Questions per day | 4 at most, none from 00:00 to 06:00 |
| Which quest | Behind schedule first. 7× a week is due daily, 3× from Tuesday, 1× from Thursday. |
| Task costs | Small 1, medium 2, large 4 |
| Weekly goal | All required quests done: AI tasks are free until Monday |
| Out of tokens | The agent declines the *new* task and suggests quests |
| Force skip | A button on the dashboard: next task, 2 hours or 8 hours |

## Install

You need Node.js 20 or newer.

```sh
npm install -g github:weisser-dev/good-habits-mcp#v0.3.0
good-habits init --preset new-year     # or: balanced, household
```

`init` asks for your subscriptions, the frequency of each quest and which of them need a photo. Until that is done, nothing is enforced.

### Connect your agents

```sh
good-habits connect
```

This finds Claude Code and Codex on your computer and sets them up. You can repeat it after every update.

| | Claude Code | Codex |
| --- | --- | --- |
| MCP server | yes | yes |
| Skill `good-habits`: when to start and finish a task, when to ask | `~/.claude/skills` | `~/.agents/skills` |
| Reminder of the skill with every message | `UserPromptSubmit` hook | not needed |
| Real plan usage | status line, if you have none | `notify` command, if you have none |

**Other MCP clients** (Cursor, Gemini CLI, Claude Desktop and more)

```json
{ "mcpServers": { "good-habits": { "command": "good-habits", "args": ["mcp"] } } }
```

The server explains the rules to every client by itself. Some clients ignore these server instructions; for them, copy [the skill](skills/good-habits/SKILL.md) into their skills folder or [examples/AGENTS.md](examples/AGENTS.md) into your global agent instructions.

### Dashboard

While an agent session is open, the dashboard is at <http://localhost:4664>. To have it always available, run `good-habits serve`. It also offers MCP over HTTP at `http://localhost:4664/mcp`.

To take proof photos with your phone, or to share one state between several computers:

```sh
good-habits serve --host 0.0.0.0
good-habits link     # personal link, open it once on your phone
```

Agents on other computers connect to `http://<address>:4664/mcp` with the header `Authorization: Bearer <key>`; the key is the last part of that link. The connection is plain HTTP, so use it only in a network you trust or put an HTTPS proxy in front and set `web.publicUrl` in `config.json`.

### Docker

One container can serve all your computers and agents. The image is built from this repository:

```yaml
services:
  good-habits:
    build: https://github.com/weisser-dev/good-habits-mcp.git#v0.3.0
    command: ["serve", "--host", "0.0.0.0", "--public-url", "https://habits.example.com"]
    environment:
      TZ: Europe/Berlin       # decides when a day, a week and the quiet hours begin
    volumes:
      - ./data:/data          # must be writable for user id 1000
    ports:
      - "4664:4664"
```

On every computer, install the package as above and connect its agents to the shared server. The key is in `data/access-key`:

```sh
good-habits connect --url https://habits.example.com --key-file access-key
```

An agent that only has SSH access to the Docker host can use MCP over stdio: `ssh <host> docker exec -i <container> good-habits mcp`.

## Subscriptions

The plan presets (`claude-pro`, `claude-max`, `codex-plus`, `codex-pro`, `gemini`, `copilot`, `cursor`, `api`) are starting points. An MCP server cannot read your real usage limits, and providers change them often, so set the numbers to match your experience:

- **Included tokens:** how many *quest tokens* the plan gives you per window. These are not the tokens of a language model.
- **Reset:** the length of the window in hours, for example 5, 24 or 168. It opens with the first task.
- **Agents:** the names of the agents that run on this plan. Unknown agents use the first subscription.

### Real plan usage

The dashboard and `get_status` also show how full your plan really is, as far as the clients reveal it. Claude Code passes the usage of its 5-hour and 7-day windows to the status line (Pro and Max plans), Codex writes it into its session files. `good-habits` reads only these percentages and reset times, never your login. Other clients do not offer the numbers. The usage is information for you; it does not change any quest tokens.

## Time windows and longer rhythms

Your quests are your own data: they live in `config.json` of your server, never in the code. Besides the times per week, a quest can have

- **time windows:** agents ask only then, for example 06:00-11:00 for the morning workout, or 11:30-13:30 and 15:30-17:00 for the dog walk. You can mark it as done at any time.
- **a longer period:** once every 2 weeks for the bed sheets. It becomes due halfway and does not hold up the weekly goal before its last week.

## Set it up by talking

Use the `setup` prompt of the server, or just ask: *"Make the gym three times a week, with a photo"*, *"I now have Codex Plus as well"*, *"Ask me about sport only in the morning"*, *"No quest questions for the next two hours"*.

| Tool | Purpose |
| --- | --- |
| `start_task`, `finish_task` | Begin and complete a task |
| `report_quest` | Record your answer: done or not yet |
| `get_status` | Last question and answer, tokens and real usage per subscription, quests, running tasks |
| `save_quest`, `remove_quest` | Change quests |
| `save_subscription`, `remove_subscription` | Change AI subscriptions |
| `update_settings`, `pause_questions` | Change the rules, or have some peace |

There is deliberately no tool for a force skip or a photo upload. Those belong to you.

## Photo proof

For a quest with proof, the agent gives you a link to the dashboard, where you take or choose a photo. The photo is made smaller and freed of metadata such as its location in your browser, then stored in `~/.good-habits/proofs`. It is not sent to an AI model and not judged. Each photo counts once and is deleted after 30 days.

## Command line

```
good-habits status              tokens and quests of this week
good-habits done <quest>        mark a quest as done
good-habits skip [--hours N]    force skip: next task, or N hours
good-habits serve               dashboard and MCP over HTTP
good-habits link                personal link for your phone
good-habits connect             set up or update your agents
```

## Good to know

- **It is a nudge, not a lock.** It works because agents follow instructions and because you are honest with yourself. Anyone with access to your computer account can change the files.
- **Everything stays local.** No account, no telemetry. The only outgoing connection is the one to your own shared server, if you use one. What an agent reads through MCP, such as quest names, becomes part of its conversation with its provider.
- **Requests from other devices need the access key.** On the computer itself, every user account can open the dashboard, so think twice on shared machines.
- **It is not medical help.** If you feel you cannot stop and it hurts your life, please talk to someone you trust or a professional.

## Development

```sh
npm ci
npm test
npm run site    # builds the GitHub Page into _site
```

`src/engine.js` holds all rules as pure functions. The server, the dashboard and the demo on the website use the same file.

## License

[MIT](LICENSE)
