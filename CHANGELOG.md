# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org).

## [0.3.0] - 2026-12-26

### Added

- `good-habits connect` sets up Claude Code and Codex: MCP server, skill, reminder and plan usage
- Skill `good-habits` that tells agents when to start and finish tasks and when to ask
- `get_status` and the dashboard show when you were last asked, by whom, and your answer
- Real usage of Claude and Codex plans, as reported by their clients
- Time windows for quests, and quests that count over several weeks
- The command line works with a shared server

### Changed

- Quests with an open time window are asked about before quests that can wait

## [0.2.0] - 2026-12-26

### Added

- Dockerfile, to run one server for all computers and agents
- `serve --public-url` for a server behind a reverse proxy

### Security

- The login cookie is limited to HTTPS when the public address uses HTTPS

## [0.1.0] - 2026-12-26

### Added

- MCP server over stdio and HTTP with one state shared by all agents
- Quests with weekly targets, required or bonus, optionally with photo proof
- AI subscriptions with their own included tokens and reset windows
- Shared limits for questions: 80% spent, 45 minutes apart, daily maximum, quiet hours
- Dashboard with force skip, photo upload, undo and setup page
- Command line with the presets balanced, new-year and household
- Website with a live demo that runs the real rules

[0.3.0]: https://github.com/weisser-dev/good-habits-mcp/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/weisser-dev/good-habits-mcp/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/weisser-dev/good-habits-mcp/releases/tag/v0.1.0
