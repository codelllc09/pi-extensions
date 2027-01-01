**English** · [简体中文](docs/README.zh-CN.md)

# pi-clean-view

Watch Pi work, then fold its tool calls, progress and model-provided thinking above the answer.

![Completed work folded above a clean answer](./docs/images/folded.png)

- Click **▸ Completed in 10s** in fullscreen Pi to expand one turn. Click **▾** or the label to fold it again.
- **F2** toggles all turns in either terminal mode. Remap with `PI_CLEAN_VIEW_KEY` (e.g. `f6`) or set it to an empty string to disable. History folds when the next run starts.
- Elapsed time spans the first model request through the last reply, including tools. A recorded CC interval takes precedence. Plain replies have no toggle.
- Failed tools fold too. Pi warnings, interruptions and model errors stay visible. Live thinking is visible even with `hideThinkingBlock` enabled.

To try it alone from the repository root, run `pi --no-extensions -e ./packages/pi-clean-view`.
For all projects, run `pi install ./packages/pi-clean-view`.

Does not change session data, model context or settings.
