**English** · [简体中文](./docs/README.zh-CN.md)

# pi-extensions

Monorepo for [Pi](https://pi.dev) extensions.

| Package | What |
|---|---|
| [`pi-artifact-cards`](packages/pi-artifact-cards) | open files from the latest Pi reply and find earlier deliveries with `/artifacts` |
| [`pi-audio-input`](packages/pi-audio-input) | record or attach audio, preview the waveform, transcribe locally or via optional cloud ASR |
| [`pi-clean-view`](packages/pi-clean-view) | show live thinking and tool calls, then fold finished work automatically |
| [`pi-copy-reply`](packages/pi-copy-reply) | copy any past assistant reply to the clipboard (`/copy-reply` picker, last, or Nth-newest) |
| [`pi-img-paste`](packages/pi-img-paste) | image paste: `[figN]` labels, figure chips, thumbnails, in-terminal viewer |
| [`pi-inapp-browser`](packages/pi-inapp-browser) | hidden in-app browser tool: open pages, run page JS, live screenshot cards and in-terminal thumbnails |
| [`pi-quote-blocks`](packages/pi-quote-blocks) | Codex-style quote blocks: select a passage, get a block card above the editor |
| [`pi-moderation-guard`](packages/pi-moderation-guard) | keep the conversation going when the provider rejects a historical image as sensitive |
| [`pi-session-topics`](packages/pi-session-topics) | session topic + rolling Last-3 summary chips for the footer |
| [`pi-taskwatcher`](packages/pi-taskwatcher) | progress chips for background tasks, auto-detached bash, hung-tool watchdog, wake-ups |
| [`pi-tui-md-renderer`](packages/pi-tui-md-renderer) | Minimal-style Markdown for replies, per-block copy and inline local images |
| [`pi-turn-navigator`](packages/pi-turn-navigator) | preview and jump between prompts from either edge of the fullscreen conversation |
| [`pi-turn-stats`](packages/pi-turn-stats) | live working time split into thinking/tools, plus per-turn tool, failure, token and completion stats |

## Recommended third-party packages

Not maintained here; install with `pi install npm:<name>`.

| Package | What |
|---|---|
| [`pi-web-access`](https://github.com/nicobailon/pi-web-access) | web search, URL fetching, PDF extraction, YouTube and local video analysis |
| [`pi-mcp-adapter`](https://github.com/nicobailon/pi-mcp-adapter) | MCP (Model Context Protocol) adapter |
| [`pi-subagents`](https://github.com/nicobailon/pi-subagents) | single-agent delegation, scripted multi-agent workflows |
| [`@avifen/computer-use-linux`](https://github.com/agent-sh/computer-use-linux) | native Linux desktop control: AT-SPI trees, screenshots, window targeting, input |
| [`pi-cc-steer`](https://github.com/panbergco/pi-cc-steer) | Claude Code-style mid-turn steering |
| [`pi-session-switch`](https://github.com/w-winter/dot314) | session picker with a live preview pane (`/switch-session`) |
| [`@howaboua/pi-live-voice`](https://github.com/IgorWarzocha/howaboua-agent-stuff) | realtime voice, dictation, and LAN remote control |
| [`@narumitw/pi-starship`](https://github.com/narumiruna/pi-extensions) | Starship-style TOML footer with Nerd Font icons and presets |
| [`@narumitw/pi-usage`](https://github.com/narumiruna/pi-extensions) | provider usage, limits, reset times, API balances |
| [`@juicesharp/rpiv-ask-user-question`](https://github.com/juicesharp/rpiv-mono) | structured questionnaire with typed options |
| [`cc-safety-net`](https://github.com/kenryu42/cc-safety-net) | blocks destructive commands and secret file access |

## Install

Use Bash with `pi` and `python3` on PATH. On Windows use Git Bash and `python` (Python 3).
Both scripts install into the user-level pi settings (`~/.pi/agent/settings.json`).
They accept UTF-8 JSON with or without a byte order mark (BOM).
Both exit with a nonzero status if an installation or lockfile check fails.
If Pi settings change during the filter update, retry after the other writer finishes.

```bash
./install-these-pkgs.sh          # maintained packages from npm, private ones from this clone
./install-recommended-pkgs.sh    # the third-party packages above
```

Both take `-n` to print the commands without running them. `install-these-pkgs.sh --checkout` installs the same maintained packages from the clone. A single package can also be fetched on demand and dropped into `~/.pi/agent/extensions/<name>/`, or the designated location inside a project directory.

Both scripts match npm packages by name, including scoped and versioned sources.
Packages listed in both `settings.json` and `~/.pi/agent/npm/package.json` use the agent lockfile.
If `settings.json` pins an exact version, the scripts report conflicting exact
versions in the manifest and check the installed version after npm runs.
For a missing dependency, `pi install` keeps the version or range from `settings.json`.

The recommended installer excludes `council-mode` for `pi-subagents` only when no `skills` filter is set. Existing filters and other package options are preserved.
If the settings file has multiple hard links, add the filter manually to keep the links intact.

## License

MIT
