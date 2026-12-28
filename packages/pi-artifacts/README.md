**English** · [简体中文](./docs/README.zh-CN.md)

# pi-artifacts

Open files directly from Pi's reply. **Files** lists the deliverables. **Changes** shows the other files Pi edited and how many lines changed.

> Prepare five launch files for Atlas and update the signup code.

![Pi shows three of five launch files and the three other files it changed](./docs/images/overview.png)

The five launch files appear only in **Files**. The **+9 −1** total covers the three code files.

## Install

From the root of this repository, run `pi install ./packages/pi-artifacts`. In an open Pi session, run `/reload`.

To try it for one session, run `pi -e ./packages/pi-artifacts` instead.

## Open a file

In a terminal that supports local links, click a filename to open it or the directory in the header to open the folder. In fullscreen mode, click **▸ 2 more** to see the entire kit and **▴ Show less** to collapse it. Each card expands independently. Regular mode shows every row.

![Expanded Files card with five linked filenames, descriptions, sizes and a shared folder](./docs/images/expanded.png)

Use `/artifacts` to find earlier files or open them without clickable links. The picker shows the current branch, newest replies first. With one file, it skips straight to step 2. Open the file, open its folder or copy the absolute path.

| 1. Select a file | 2. Choose an action |
| --- | --- |
| ![File picker with preview.html selected](./docs/images/picker.png) | ![Actions for preview.html with Open folder selected](./docs/images/actions.png) |

## Read the cards

- **NEW** marks a file Pi created. **MOD** marks a file it changed. Pi leaves the badge blank if the contents stayed the same or it cannot verify the action. Narrow windows may hide the column.
- **Files** lists files the model marks for delivery. The extension asks it to do this in interactive sessions. Unmarked edits can still appear in **Changes**. Ordinary paths, Markdown links, code examples and interrupted replies stay intact.
- **Changes** tracks successful local `write` and `edit` calls. It appears once after queued follow-ups finish, if changes remain. It skips shell commands, aborted runs and files restored to their original contents. A dash means a count or total is unavailable.

A declaration looks like `:artifact[Landing page]{path="~/project/launch/preview.html"}`. Pi groups all valid declarations from a reply into one card, even with text between them. Pi trims redundant filenames, action prefixes and format labels from descriptions.

Pi compares size-limited snapshots. Concurrent writes from other processes can affect the result. Badges reflect the action at delivery time. A follow-up that delivers the same file can have a different badge.

## Reopen a session

Pi restores saved badges and fills in incomplete Files cards. Missing cards fall back to inline links and `/artifacts`. In the original working directory, Changes omits files recovered in the adjacent Files card. Forks keep their saved summaries. The extension leaves saved replies untouched.

Expanding or collapsing a card refreshes file sizes and availability. A missing file shows **Unavailable** or **!** in a narrow window.
