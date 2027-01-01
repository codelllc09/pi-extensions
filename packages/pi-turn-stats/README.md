**English** · [简体中文](docs/README.zh-CN.md)

# pi-turn-stats

Show live elapsed time on Pi's Working line while a turn runs, and an italic blockquote one line below each completed Pi reply, including saved replies.

> *2 tools · **1 failed** · 2.1k tokens · done 12/29 1:07 AM*

![Completed replies with per-turn statistics quotes](./docs/images/stats.png)

While a turn runs, the working line counts elapsed seconds and splits them into thinking and tool time, e.g. `Working for 20s ( 3s ·  17s)`. Thinking covers the rest of the turn outside tool execution; tools is the wall-clock time with any tool running, so parallel tools count once. The icons need a Nerd Font. After the reply, the quote counts tool results and failures, sums reported model tokens for that turn and shows local completion time. Narrow terminals prioritize failures. A matching CC summary is shown only once.

To try it alone from the repository root, run `pi --no-extensions -e ./packages/pi-turn-stats`.
For all projects, run `pi install ./packages/pi-turn-stats`.

Works with or without [pi-clean-view](../pi-clean-view). Does not change session data, model context or settings.
