**English** · [简体中文](./docs/README.zh-CN.md)

# pi-stderr-guard

Appends one factual line to a `bash` tool result when a read-only inspection
command threw its stderr away, so an empty output is not mistaken for "absent".

```
$ ls ~/.agents/skills/fleet 2>/dev/null
[stderr-guard] This command discarded stderr (2>/dev/null): an empty output may
mean "missing / not permitted" rather than "empty". To confirm, drop the
redirect or use ls -la / stat / readlink -f.
```

## Why

`ls x 2>/dev/null` prints the same nothing for "x is empty", "x does not
exist" and "x is a dangling symlink". A model reading that output concludes
"empty" or "no such thing" from evidence that could not have shown otherwise.
The note does not block anything; it just states what the command hid.

## When it fires

All of these hold:

- the tool is `bash` (nested codemode calls included);
- the result has no command output: `structuredContent.output` is empty when
  structured content is present, otherwise the tool text is `(no output)`
  (possibly followed by an exit-code line). Commands that print anything are
  left alone;
- a segment of the command starts with a read-only inspection command: `ls`,
  `cat`, `stat`, `readlink`, `test` / `[`, `find`, `grep` / `rg`, `wc`, `head`,
  `tail`, `diff`, `jq`, ... or a read-only `git` subcommand (`status`, `log`,
  `rev-parse`, ...);
- that same segment contains `2>/dev/null` or `2>&-`. `2>&1` keeps stderr, so
  it does not count, and a redirect on another segment of a compound command
  does not count either; a trailing group redirect that forms its own `}`,
  `)`, `done` or `fi` segment is not attributed to the commands inside the
  group.

Git Bash on Windows also accepts executable names such as `ls.exe` and
`git.exe`, including quoted paths with spaces.

The note is also added to `structuredContent.output`, so codemode scripts that
print a nested bash result show it too.

## Install

```bash
pi install ~/Work/pi-extensions/packages/pi-stderr-guard
```

Disable for a session: `PI_STDERR_GUARD=off`.

## Rules

Only `node:` builtins and the pi host are imported at runtime; no configuration.
