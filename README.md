**English** · [简体中文](./docs/README.zh-CN.md)

# pi-extensions

Monorepo for [Pi](https://pi.dev) extensions. Each package under
`packages/` is an independent npm package with its own version and
changelog.

| Package | What |
|---|---|
| [`pi-copy-reply`](packages/pi-copy-reply) | copy any past assistant reply to the clipboard (`/copy-reply` picker, last, or Nth-newest) |
| [`pi-img-paste`](packages/pi-img-paste) | image paste: `[figN]` labels, figure chips, thumbnails, in-terminal viewer |
| [`pi-nerdfont-unescape`](packages/pi-nerdfont-unescape) | Nerd Font icons in the TUI: ASCII escape protocol, code-span protection, input escaping |
| [`pi-quote-blocks`](packages/pi-quote-blocks) | Codex-style quote blocks: select a passage, get a block card above the editor |
| [`pi-session-topics`](packages/pi-session-topics) | session topic + rolling Last-3 summary chips for the footer |
| [`pi-stderr-guard`](packages/pi-stderr-guard) | flags read-only shell checks that discard stderr, so an empty output is not mistaken for absent |
| [`pi-taskwatcher`](packages/pi-taskwatcher) | progress chips for background tasks, auto-detached bash, hung-tool watchdog, wake-ups |
| [`pi-transcribe`](packages/pi-transcribe) | one `transcribe()` tool: speech in audio/video becomes timestamped text |
| [`pi-write-guard`](packages/pi-write-guard) | read-before-write for the `write` tool: no overwriting an unseen or changed file |

## Recommended third-party packages

Not maintained here; install with `pi install npm:<name>`.

| Package | What |
|---|---|
| [`pi-web-access`](https://github.com/nicobailon/pi-web-access) | web search, URL fetching, PDF extraction, YouTube and local video analysis |
| [`pi-mcp-adapter`](https://github.com/nicobailon/pi-mcp-adapter) | MCP (Model Context Protocol) adapter |
| [`pi-subagents`](https://github.com/nicobailon/pi-subagents) | single-agent delegation, scripted multi-agent workflows |
| [`@agent-sh/computer-use-linux`](https://github.com/agent-sh/computer-use-linux) | native Linux desktop control: AT-SPI trees, screenshots, window targeting, input |
| [`pi-cc-extensions`](https://github.com/minuque/pi-cc-extensions) | Claude Code-style TUI output |
| [`pi-cc-steer`](https://github.com/panbergco/pi-cc-steer) | Claude Code-style mid-turn steering |
| [`@narumitw/pi-usage`](https://github.com/narumiruna/pi-extensions) | provider usage, limits, reset times, API balances |
| [`@juicesharp/rpiv-ask-user-question`](https://github.com/juicesharp/rpiv-mono) | structured questionnaire with typed options |
| [`cc-safety-net`](https://github.com/kenryu42/cc-safety-net) | blocks destructive commands and secret file access |

## Rules

- Packages never import each other: Pi loads each package with its own
  module root. Share code by publishing it as a package.
- Each package lists the host packages it imports under `peerDependencies`.

## Develop

```bash
npm install
npm run check        # typecheck + tests for every package
```

`npm test` also runs two local-only gates that CI skips: the pi-transcribe
ASR suite (needs the local funasr environment) and the pi-taskwatcher
watchdog-threshold suites (several minutes of waiting).

## Release

Publishing runs on GitHub Actions with OIDC; there is no npm token. Bump
the package version (and the lockfile), commit, then push one tag per
package, named after its directory:

```text
pi-img-paste@v0.1.0
```

Push tags one at a time: GitHub creates no push event for a push that
carries more than three tags.

## License

MIT
