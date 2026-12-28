**English** · [简体中文](./docs/README.zh-CN.md)

# pi-artifacts

Show the files Pi delivers in a card below its reply. Ordinary paths and Markdown links keep their usual behavior.

From the repository root, try it for one interactive session:

```sh
pi -e ./packages/pi-artifacts
```

Ask Pi to produce a file. The extension asks the model to mark final deliverables. If it omits the declaration, no card appears.

- Load `pi -e ./packages/pi-artifacts -e ./packages/pi-changes` for **NEW** and **MOD** badges. They reflect observed creations and edits. Unverified files have no badge.
- Saved badges reflect the delivery. Reopening a session never infers them from descriptions or current file sizes.
- In fullscreen mode, click **▸ N more** or **▴ Show less** to toggle this card. Regular mode shows all files.
- When space allows, files in one folder share a directory link in the header and take one row each.
- The card hides descriptions that repeat a filename, even without its numeric prefix, and trims common action prefixes and trailing format labels.
- In terminals supporting local links, open a file by its name or its folder by the directory link.
- Run `/artifacts` to open a file or folder or copy the absolute path. The picker lists this branch’s files, newest replies first.
- Reopening a session restores saved cards. Expanding or collapsing refreshes sizes and availability. Missing files show **Unavailable** or **!** in very narrow windows.

The model marks each file on its own line, e.g. `:artifact[Demo video]{path="~/Videos/demo.mp4"}`. Pi collects all valid declarations in one card, even when paragraphs separate them. Explanations, code examples and interrupted replies stay visible.

On replay, Pi fills in incomplete cards. If a card is missing, its files appear as inline links and in `/artifacts`. Saved replies stay unchanged.
