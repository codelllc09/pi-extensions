**English** · [简体中文](./docs/README.zh-CN.md)

# pi-artifact-cards

Open the files Pi delivers at the end of a reply. Click a filename or use `/artifacts` to find an earlier delivery.

![Five launch files with links, descriptions, sizes and a shared folder](./docs/images/expanded.png)

## Install from npm

For interactive Pi 1.x, starting with 1.10.0. Available on npm after the first release.

```sh
pi install npm:pi-artifact-cards
```

In an open Pi session, run `/reload`.

To try it for one session without changing your settings, run

```sh
pi -e npm:pi-artifact-cards
```

## Try it

> Update the Atlas landing page and publishing schedule. Create a launch announcement, checklist and app icon. Update the signup code and tests, too.

**Files** lists the five launch assets. Routine code edits and tests stay out of the card.

In fullscreen mode, click **▸ 2 more** to see all five files or **▴ Show less** to collapse the card. Regular mode shows every file.

## Open a file

Click a filename to open it or a directory to open the folder. If your terminal doesn’t support local links, use `/artifacts`.

The picker lists delivered files from the current session branch, newest replies first. With just one file, it opens the action menu directly. **Copy path** copies the absolute path.

| 1. Select a file | 2. Choose an action |
| --- | --- |
| ![Select preview.html in the file picker](./docs/images/picker.png) | ![Open the file, open its folder or copy its path](./docs/images/actions.png) |

## How files get onto the card

The implementation draws on how Codex presents deliverables at the end of a reply. In interactive Pi, the extension adds a short instruction to the system prompt. The model chooses which files to deliver and marks each one on its own line, for example `:artifact[Landing page]{path="~/project/launch/preview.html"}`.

The extension turns those markers into a **Files** card. Ordinary paths, Markdown links and code examples stay in the reply. If the model skips a file, ask Pi to deliver it explicitly. This works for a standalone script, too.

## What the badges mean

- **NEW** means Pi created the file. **MOD** means it changed an existing file. The extension verifies these actions through Pi’s `write` and `edit` calls. The badge stays blank for unchanged files or when the extension can’t verify the action. Narrow windows may hide the column.
- **Unavailable** means Pi can’t access the file. Very narrow windows show **!**. Expanding or collapsing the card refreshes sizes and availability.

Saved badges describe that turn. Links open the file currently at that path. The card works outside Git repositories. For working tree status, diffs and history, use **Git** (`git status`, `git diff`, `git log`).
