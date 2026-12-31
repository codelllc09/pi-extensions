**English** · [简体中文](docs/README.zh-CN.md)

# pi-moderation-guard

Keep a Pi conversation going when the provider rejects a historical image as sensitive.

- Watches for provider errors like `input new_sensitive, messages[N]'s content[M] image is sensitive`.
- Replaces that image in future model requests with a text placeholder, omits the failed assistant attempt from model context, shows a persistent notice (raw provider id and model name), and automatically continues the conversation.
- Raw session history, the UI transcript, exports, and the local image file are not modified — you can still view the original image in the session.
- Fallback: if the provider's message index cannot be matched, the newest remaining image is tried. Stops after 5 consecutive recoveries and leaves Pi's original error visible.
- Only handles image-moderation errors; other errors are left untouched. Does not bypass provider review.

To try it alone from the repository root, run `pi --no-extensions -e ./packages/pi-moderation-guard`.
For all projects, run `pi install ./packages/pi-moderation-guard`.
