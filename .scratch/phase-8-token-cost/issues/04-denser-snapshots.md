# Make snapshots denser

Status: resolved
Blocked by: 01

## Acceptance

- Long runs of similar rows or items are collapsed, with a line that says how many and how to see them.
- Long `href`s are shortened and redundant text is dropped.
- Everything collapsed is reachable with `root` or a higher limit, and refs keep their numbers.
- The long table and app page scenarios shrink; the sizes are recorded.
- The Technical specification is updated.

## Comments

2026-12-27, design:

- Condensing applies to a snapshot taken with neither `root` nor `maxLines`, including the one attached to a receipt, a navigation, a wait or a run. With either argument, and for `snapshot()` inside a `browser_run` script, the snapshot is complete as before.
- A run of more than 30 sibling rows, list items, options or tree items keeps the first 20 and the last 3, and every one that is focused, selected or checked or holds such an element. One line says how many were left out and gives a ref of their container to pass as `root`.
- An `href` longer than 80 characters is cut and ends with `…`.
- A row's name is dropped when its cells are printed and say the same. Other text that only repeats a printed name is dropped too.

2026-12-27, after review:

1. A snapshot with `root` and no `maxLines` allows 5,000 lines, so that following an omitted-rows line shows the rows. That line also names `scope: "full_page"` when the snapshot it is in has that scope.
2. When any `href` was shortened, one closing line says so and how to see it in full.
3. Repeated-text removal never compares text in a frame with a name outside that frame, also when the frame's owner is not printed.
4. Old reply files are deleted only when `captures` is a real folder, not a link.
5. Cutting a long `href` or name must not copy the whole string first.

Left as they are: offscreen rows of a visible frame and unmasked URLs in late navigation notes (both older than this work), the repeated cleanup scan, and a preview that cuts a row's cells (the saved file has them).
