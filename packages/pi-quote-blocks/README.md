**English** · [简体中文](./docs/README.zh-CN.md)

# pi-quote-blocks

Select any passage of a reply and respond to just that part — Codex-style
quote blocks, entirely in the terminal.

```
❝ Q1 · 3 lines
│ The cache should expire after 24 hours.
│ … +1 more
❝ Q2 · 1 line
│ switch to docker compose deploy
──────────────────────────────────────────────
❯ [Q1] is this right? [Q2] and this?
```

![Quote cards above the editor with draft markers](./docs/images/cards.png)

## Install

```bash
pi install npm:pi-quote-blocks
```

Or from source, from the root of a clone of this repo: `pi install ./packages/pi-quote-blocks`

## Usage

The quote key is `Alt+R` on Windows and `Alt+Q` elsewhere. In WSL, set
`PI_QUOTE_KEY_QUOTE=alt+r` if Pi reserves `Alt+Q` for queued messages.

| Action | Effect |
|---|---|
| Select transcript text and press the quote key | Quote the selection and insert `[Qn]` at the cursor |
| Press the quote key without a selection | Quote the clipboard contents (Pi copies selections by default) |
| `/quote [n]` | Quote the nth-last assistant reply (default: last) |
| `Alt+E` | Block manager — docked window, live preview; `e` edit · `r` remove · `i` insert marker · Enter for more |
| `Alt+H` | Fold / expand cards |
| Submit | Markers expand to `> quotes`; unreferenced blocks are dropped |

`/quotes` opens the same manager (subcommands: `clear` `fold` `unfold`
`edit Qn` `remove Qn` `preview`). Cards render above the editor while you
compose; delete a `[Qn]` marker and its card disappears. Numbering
restarts at Q1 per batch.

## Configuration

| Env | Default | Meaning |
|---|---|---|
| `PI_QUOTE_KEY_QUOTE` | `alt+r` (Windows) or `alt+q` (elsewhere) | Quote |
| `PI_QUOTE_KEY_FOLD` | `alt+h` | Fold or expand cards |
| `PI_QUOTE_KEY_MANAGE` | `alt+e` | Open the block manager |
| `PI_QUOTE_FOLD_LINES` | `8` | Auto-fold beyond this many card lines |
| `PI_QUOTE_CLIPBOARD` | on | `=0` disables the clipboard fallback |
| `PI_QUOTE_DEBUG` / `PI_QUOTE_DEBUG_LOG` | off / `quote-blocks-debug.log` in the Windows temp directory or `/tmp` elsewhere | Debug log |

Nonempty key settings override the defaults. Use Pi key IDs separated by
commas to bind multiple keys. Hints skip keys reserved by Pi or assigned
to a later action here (quote, fold, then manage).
`alt+shift+<letter>` works with the Kitty keyboard protocol in pi-tui 1.10.0
and later. Earlier versions warn at startup.

## How it works

Terminal editors are plain text grids, so no inline floating blocks:

1. **Cards** render in the widget area above the editor
2. The draft holds only short `[Qn]` markers — position = quote anchor
3. **On submit** an input-event transform expands markers to Markdown
   quotes (`> …`), blank-line padded so lazy continuation cannot swallow
   your annotations

Quotes and selections are private to each session. Copies loaded in the same
editor share one draft. `/reload` restores marked quotes only if the draft
and last user turn still match, even after removing or reordering copies.
New blocks skip markers already in the draft. Closing the first copy cancels
pending edits and clipboard reads across all copies. An open editor or block
manager cannot change a replacement block, even if its marker and text match.

## Compatibility

Live selection reads renderer internals (`getActiveSelectionText`,
`clearTextSelection`, `requestRender`, `hasOverlay`). Each press of the quote key
checks them before use. Outside fullscreen mode, with a dialog open or if
the renderer call fails, the plugin falls back to the clipboard
(`pbpaste` / `xclip` / `xsel` / `wl-paste` /
`termux-clipboard-get` / `Get-Clipboard`). `TESTED_PI_VERSIONS` (**1.0.3**,
**1.4.0**, **1.7.0**, **1.8.0**) records versions tested in Pi.
Newer versions use the same probe.

## Development

```bash
npm install && npm run typecheck && npm test
```

## Credits

Selection acquisition (the widget-bridge trick and API probing) derives
from [alandarev/pi-quote](https://github.com/alandarev/pi-quote) v0.1.2
(MIT); the block architecture, marker expansion, and folding are this
repo's work. See `LICENSE`.
