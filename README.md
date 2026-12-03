<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-white.png">
  <img src="docs/assets/logo-black.png" alt="AgentBase logo" width="96">
</picture>

# AgentBase

**The desktop home for your AI coding agents.**
Run many terminal agents side by side, see what each one is doing, let them work as a team,
and keep every change reviewable and undoable.

[![CI](https://github.com/optimusprimefaruki/AgentBase/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/optimusprimefaruki/AgentBase/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-3ecf8e.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)
![Electron](https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)

<img src="docs/screenshots/building-closeup.png" alt="The Building view: each agent has an office; one walks over to ask another a question" width="760">

</div>

---

## Why AgentBase

Coding agents are great one at a time. With five of them running, you lose track: who is waiting for
an answer, who touched which file, what changed, and how to undo it. AgentBase is a control center for
exactly that. It runs the agent CLIs you already use in real terminals (or as a native chat) and adds
everything around them: status, review, checkpoints, teamwork, models and history.

## Highlights

| | |
|---|---|
| **Every agent in one window** | A grid of live sessions per workspace. Each card shows whether the agent is *working*, *waiting for you*, *idle* or *stopped*, with desktop notifications when one needs you. |
| **The Building** | A 3D office tower for your project. Each workspace is a floor and each agent has its own office. When agents talk to each other you see them get up, walk over and say it. |
| **Agent teams** | Pick a lead, give it a mission, and it delegates tasks to the others through a built-in tool server. A task board and a message log show who asked whom for what. |
| **Undo any turn** | Before each agent turn AgentBase takes a checkpoint in a shadow repository (your `.git` is never touched). Preview and restore with one click. |
| **Review with confidence** | A git panel that knows which agent changed which lines, conflict warnings when two agents edit the same file, worktrees per workspace and a quality gate that runs your checks. |
| **Native chat for OpenCode** | OpenCode sessions open as a modern chat: live tool cards, thinking/reading/searching status, model picker with measured speed, and permission prompts inline. |
| **Claude Code with your account** | Run the official Claude Code CLI in a session and sign in with your own Claude account. AgentBase never sees or stores the credentials. |
| **Bring any model** | A local OpenAI-compatible gateway with fallback chains, smart routing and free-tier meters, or let each agent use its own providers directly. |
| **Context, under control** | Project memory files, a skills manager with permissions, and MCP servers configured once for every agent. |
| **Look back** | Full-text search across every transcript, session replay, a compare mode that runs one task through several agents, and a usage dashboard. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/sessions.png" alt="Sessions grid"><br><sub><b>Sessions.</b> Four agents at work; one is waiting for an answer.</sub></td>
    <td width="50%"><img src="docs/screenshots/team.png" alt="Agent team board"><br><sub><b>Agent team.</b> Roster, task board, messages and a who-talked-to-whom graph.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/building-talk.png" alt="A floor of the Building"><br><sub><b>A floor.</b> Name plates show each agent's task and status.</sub></td>
    <td width="50%"><img src="docs/screenshots/building-tower.png" alt="The whole tower"><br><sub><b>The tower.</b> Every workspace is a floor; lit windows mean agents are busy.</sub></td>
  </tr>
</table>

## Supported agents

| Agent | How it runs | Notes |
|---|---|---|
| [OpenCode](https://opencode.ai) | Native chat (headless `opencode serve`) | Free OpenCode models work in *Direct* mode; any model through the gateway. |
| Claude Code | Terminal session (official `claude` CLI) | Sign in with your Claude account, or use any auth method Claude Code supports. |
| Any other CLI | Terminal session | Aider, a shell, a script: anything you can run. Arguments are passed as an array, never through a shell. |

New agents are a small adapter away (see [Extending](#extending)).

## Getting started

### Requirements

- **Node.js 22+** and **git**.
- **Windows 10/11:** nothing else; `node-pty` ships prebuilt binaries.
- **macOS / Linux:** prebuilt binaries are used where available, otherwise a C/C++ toolchain (Xcode Command Line Tools / `build-essential`).
- **Linux:** a keyring (GNOME Keyring or KWallet) for storing API keys.
- At least one agent CLI, for example `npm install -g opencode-ai`. AgentBase can install OpenCode for you after asking.

### Run from source

```sh
git clone https://github.com/optimusprimefaruki/AgentBase.git
cd AgentBase
npm install      # also rebuilds the native SQLite module for Electron
npm run dev      # start AgentBase with hot reload
```

### First steps

1. Confirm the first-run notice: agents run with your user's permissions.
2. **Add a project**: the folder button in the sidebar, or drag a folder onto the window.
3. **New session**: pick OpenCode, Claude Code or a custom command, and give it a task title.
4. Choose how agents reach models with the **Direct / Gateway** switch:
   - **Direct**: each agent uses its own providers (and OpenCode's free models).
   - **Gateway**: add providers in *Settings → Providers & models* and build a fallback chain.
5. Open **Building** to watch your agents, or **Agent Team** to make one the lead and hand it a mission.

### Build installers

```sh
npm run dist     # Windows NSIS, macOS DMG, Linux AppImage/deb in ./release
```

Installers are unsigned; code signing and notarization are not configured.

## How it works

```
┌──────────────────────────── Renderer (React, sandboxed, no Node) ─────────────────────────────┐
│ Sessions grid (xterm.js) · native chat · Building (three.js) · team board · git · settings     │
│ Zustand stores ── typed client ── window.agentbase (preload: allow-listed invoke/on)           │
└──────────────────────────────────────────┬─────────────────────────────────────────────────────┘
                                           │ IPC, every payload validated with zod
┌──────────────────────────────────────────▼───────────────────── Main process (Node) ──────────┐
│ sessions ─┬─ PTY manager (node-pty / ConPTY) ── terminal agents (Claude Code, custom CLIs)     │
│           └─ chat engine ── `opencode serve` (HTTP + SSE) ── native chat state                 │
│ adapters (OpenCode V1/V2, Claude Code, custom) · status detector · notifications               │
│ local gateway 127.0.0.1:<random>  /v1/*  ── planner (chain, routing) ── providers (SSE, retry) │
│               /agentbase/team/* ◄── agentbase MCP bridge (stdio, one per session)              │
│ git · worktrees · file claims · quality gate · compare · checkpoints (shadow repo)             │
│ memory · skills · MCP servers · history (SQLite FTS5) · usage                                  │
│ SQLite (better-sqlite3, migrations) · OS keychain secrets (safeStorage) · redacting logger     │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Agents stay themselves.** Terminal agents run as real processes in a pseudo-terminal; OpenCode
  runs headless and AgentBase renders its conversation. Nothing an agent prints is ever executed.
- **Teams through tools.** Each session gets a small stdio MCP server with `list_sessions`,
  `send_message`, `read_messages`, `assign_task` and `report_result`, authenticated with a token that
  is unique to that session, so an agent can only speak as itself.
- **Keys never reach agents.** In gateway mode, agents get a per-session token for the local gateway;
  the gateway adds the real provider key on the way out.

### Project layout

```
src/shared/       types and the IPC contract (zod)
src/preload/      the only bridge between the UI and the main process
src/main/
  adapters/       OpenCode, Claude Code and custom-command adapters
  engine/         headless OpenCode engine for the native chat, model speed and reliability
  gateway/        OpenAI-compatible proxy: planner, routing, fallback, streaming, meters
  pty/ status/    terminals, transcripts, status detection, notifications
  git/ claims/    git service, worktrees, change attribution and conflicts
  snapshots/      checkpoints in a shadow repository
  teams/          team service and the stdio MCP bridge
  memory/ skills/ mcp/ quality/ compare/ history/ usage/ providers/ db/ ipc/
src/renderer/     React UI: views, components, stores, the Building (views/office)
tests/e2e/        Playwright tests against the real Electron app (real PTYs, real git)
```

## Security

- **Isolation:** context isolation on, Node integration off, a sandboxed preload, a strict CSP, no
  remote content; navigation and new windows are blocked, and IPC only accepts AgentBase's own UI.
- **Secrets:** API keys are stored only in the OS keychain through Electron `safeStorage` (the Linux
  plain-text fallback is refused). Configs reference secrets as environment variables instead of
  containing them, and logs redact known key formats.
- **Your accounts stay yours:** Claude Code signs in by itself; AgentBase only asks it whether you are
  signed in and never reads its credentials.
- **Execution:** commands are argument arrays; Windows `.cmd` shims pass a metacharacter check
  first. Skill scripts are never run by AgentBase, and MCP health checks only run when you click.
- **Files:** access is limited to opened projects and their worktrees; paths are validated in IPC.
- **Destructive actions** (discard, restore, remove a worktree, apply a compare result) show a preview,
  need a short-lived confirmation token, and are preceded by a restorable checkpoint.
- **Gateway:** loopback only, rejects foreign `Host` and any browser `Origin`, per-session tokens.

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Run the app with hot reload |
| `npm run verify` | Everything CI runs: secret scan, lint, format check, typecheck, unit tests, build, end-to-end tests |
| `npm test` | Unit tests (Vitest, under Electron's Node so native modules match) |
| `npm run test:e2e` | Playwright end-to-end tests (run `npm run build` first) |
| `npm run dist` | Build installers into `release/` |

A pre-commit hook (enabled by `npm install`) blocks key-like strings, `.env` files, databases, binaries
and files over 5 MB. CI runs the full suite on Windows, macOS and Linux.

## Extending

### Add an agent

1. Implement `AgentAdapter` from `src/main/adapters/types.ts`:
   - `detect()`: whether the CLI is installed, and its version.
   - `launch(ctx)`: return `{ file, args, env, cwd, display }`. Use `which()` and `toSpawnSpec()` from
     `src/main/util/exec.ts`, never a shell string. `ctx` carries the gateway URL and token, MCP
     servers, skill permissions, instruction files and extra environment.
   - `waitingPatterns`: regular expressions for the agent's prompts that wait for you.
   - `skillDirs()`, `usesGateway` and an optional `install` command.
2. Register it in `src/main/adapters/registry.ts`.
3. Add a test, and transcript fixtures under `src/main/status/fixtures/` for the status detector.

### Add a model provider

Any OpenAI-compatible endpoint can be added in *Settings → Providers & models*. Built-in profiles live
in `src/main/providers/builtins.ts`; model lists are always fetched at runtime.

## Known limitations

- Status detection for terminal agents ("working", "waiting for you") is based on output and timing;
  the patterns can be tuned in Settings.
- On Windows, *Pause* interrupts the agent (Ctrl+C), because console processes cannot be suspended safely.
- OpenCode's free models have a daily usage limit set by OpenCode; AgentBase shows when it is reached.
- Installers are not code-signed.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). AgentBase is an independent project and is not affiliated with or endorsed by the
makers of OpenCode, Claude Code or any model provider. Product names belong to their owners.
