**English** · [简体中文](docs/README.zh-CN.md)

# pi-turn-stats

Show an italic blockquote one line below each completed Pi reply, including saved replies.

> *2 tools · **1 failed** · 2.1k tokens · done 12/29 1:07 AM*

Counts tool results and failures, sums reported model tokens for that turn and shows local completion time. Narrow terminals prioritize failures. A matching CC summary is shown only once.

To try it alone from the repository root, run `pi --no-extensions -e ./packages/pi-turn-stats`.
For all projects, run `pi install ./packages/pi-turn-stats`.

Works with or without [pi-clean-view](../pi-clean-view). Does not change session data, model context or settings.
