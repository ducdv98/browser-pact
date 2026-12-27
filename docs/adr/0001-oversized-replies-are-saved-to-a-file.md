# Oversized replies are saved to a file

A text result longer than the reply limit is written in full, with credentials masked, to `~/.browser-pact/captures`, and the Agent gets its beginning, the file's path and what was left out. Cutting the result would lose data, and refusing it would make the Agent repeat a call that may have had side effects (`browser_evaluate`, `browser_cdp`, `browser_run`). The price is page data at rest, so these files are deleted after 7 days. The limit applies only to what reaches the Agent: a `browser_run` script still reads complete data.
