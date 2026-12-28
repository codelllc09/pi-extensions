**English** · [简体中文](./docs/README.zh-CN.md)

# pi-artifacts

Show the files Pi delivers in a card below its reply. Ordinary paths and Markdown links keep their usual behavior.

From the repository root, try it for one interactive session:

```sh
pi -e ./packages/pi-artifacts
```

Ask Pi to produce a file. The extension asks the model to mark final deliverables. If it omits the declaration, no card appears.

- In fullscreen mode, click **▸ N more** or **▴ Show less** to toggle this card. Regular mode shows all files.
- When space allows, files in one folder share a directory link in the header and take one row each.
- The card hides repeated names and format suffixes in descriptions.
- In terminals supporting local links, open a file by its name or its folder by the directory link.
- Run `/artifacts` to open a file or folder or copy the absolute path. The picker lists this branch’s files, newest replies first.
- Reopening a session with the extension reloads the cards. Missing files show **Unavailable**.

The model writes a standalone line such as `:artifact[Demo video]{path="~/Videos/demo.mp4"}` at the end of its reply. A closing note can follow the declarations. The TUI hides the last group of declarations and keeps the note. For older replies without a saved card, use `/artifacts` to access declared files.
