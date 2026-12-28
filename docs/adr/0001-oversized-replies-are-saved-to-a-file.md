# Oversized replies are saved to a file

A text result longer than the reply limit is written in full, masked exactly as the reply would be, to `~/.browser-pact/captures`, and the Agent gets its beginning, the file's path and what was left out. Cutting the result would lose data, and refusing it would make the Agent repeat a call that may have had side effects (`browser_evaluate`, `browser_cdp`, `browser_run`). The price is page data at rest, so files older than 7 days are deleted when the server starts or saves another. A result that no tool masks, such as the value of `browser_evaluate`, is saved unmasked. The limit applies only to what reaches the Agent: a `browser_run` script still reads complete data.

The complete unread Give-back note batch stays inline even when it exceeds the default reply limit.
