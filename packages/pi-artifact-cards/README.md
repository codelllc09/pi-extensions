**English** · [简体中文](./docs/README.zh-CN.md)

# pi-artifact-cards

Click a filename in Pi’s reply to open a file from the current turn. Use `/artifacts` to find an earlier file, open its folder or copy its path.

Line counts summarize only the edits the extension observed during this run. Use **Git** to check the working tree (`git status`), review line-by-line changes (`git diff`) or trace history (`git log`).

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

> Prepare a launch kit for Atlas with a landing page, announcement, checklist, schedule and app icon. Update the signup code and tests, too.

![Pi lists five launch files and three code changes](./docs/images/overview.png)

**Files** lists the five deliverables. **Changes** shows the three other files Pi edited. The **+9 −1** total covers those three files only. When every changed file is a deliverable, only **Files** appears.

In fullscreen mode, click **▸ 2 more** to expand a card or **▴ Show less** to collapse it. Regular mode shows every row.

![Expanded file card with linked filenames, descriptions, sizes and a shared folder](./docs/images/expanded.png)

## Open a file

Click a filename to open it or a directory to open the folder. If your terminal doesn’t support local links, use `/artifacts`.

The picker lists delivered files from the current session branch, newest replies first. With just one file, it opens the action menu directly. **Copy path** copies the absolute path.

| 1. Select a file | 2. Choose an action |
| --- | --- |
| ![Select preview.html in the file picker](./docs/images/picker.png) | ![Open the file, open its folder or copy its path](./docs/images/actions.png) |

## How to read the cards

- **NEW** means Pi created the file. **MOD** means Pi changed an existing file. The badge stays blank if the contents are unchanged or the action can’t be verified. Narrow windows may hide the column.
- **Changes** summarizes successful local `write` and `edit` calls after queued follow-ups finish. It skips shell commands, file deletions, aborted runs and files restored to their original contents. **—** means the count is unavailable.
- **Unavailable** means Pi can’t find or access the file. In very narrow windows it appears as **!**. Expanding or collapsing the card refreshes file sizes and availability.

The cards work outside Git repositories. Switching branches leaves saved counts intact. Links open the file currently at that path. Large files and concurrent writes can affect the counts.

## If a file is missing from the card

Ask Pi to include it as a deliverable. The extension asks the model to mark each file on a separate line, for example `:artifact[Landing page]{path="~/project/launch/preview.html"}`. Ordinary paths, Markdown links and code examples stay in the reply.

When you reopen a session, Pi restores saved badges. If a reply has file markers but no saved card, you can still use inline links or `/artifacts`. Saved replies stay intact.
