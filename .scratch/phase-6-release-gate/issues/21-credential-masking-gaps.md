# 21: Credential masking in multipart and base64 bodies

**What to build:** A password or token that the Technical specification's "Credential masking" rules cover never reaches an Agent through a tool that masks, whatever the encoding of the body it travels in. Found while SECURITY.md was written: `browser_network` does not mask passwords in multipart form bodies, nor in response bodies that Chrome returns base64-encoded.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Each rule under "Credential masking" is checked against every tool and place that masks, and has a verdict
- [x] Passwords and tokens in multipart form fields are masked
- [x] Text bodies that come base64-encoded are masked, and binary bodies stay intact
- [x] Each fix starts with a failing test, one of them end to end through `browser_network`
- [x] Masking stays fast on large bodies and does not change text that holds no credential

## Verdicts

Before: what the end-to-end test or a unit test showed on the old code. All listed gaps are fixed unless the last section says otherwise.

| Rule | `browser_network` | `browser_events` | `browser_cdp` | Reports | Side panel |
| --- | --- | --- | --- | --- | --- |
| Header names | ok | gap: raw `headersText` | gap: raw `headersText` | ok | ok |
| Cookies | gap: a cookie without a name | same | same | same | same |
| Query and fragment | gap: relative URLs such as `Location` | also `ws:` and `wss:` | same | relative URLs | relative URLs |
| JSON bodies | gap: base64, cut, one value per line, guarded, UTF-16 | also base64 `postDataEntries` and data chunks | same as network, also cached responses | ok | gap: UTF-16 |
| URL-encoded forms | gap: base64, unusual names, JSON in a field | same | same | gap: JSON in a field | same, and UTF-16 |
| `text/plain` forms | gap | gap | gap | gap | gap |
| Multipart forms | gap | gap in `postDataEntries` | gap | ok, a request body in base64 could show as it is | ok |

Reports and the side panel leave out a structured body that they cannot read whole. The other three tools show it with the credentials masked, up to the point where it was cut.

## Evidence

- `tests/e2e/results.test.ts`, "network results, events and raw browser commands mask credentials in every body encoding": a page sends eight bodies and opens a WebSocket. On the old code 32 places leaked. It passes now, and the bytes of a binary body and of a file in a form are unchanged.
- `tests/e2e/panel.test.ts`: a UTF-16 form leaked in the side panel before, and is masked now.
- `tests/unit/credential-mask.test.ts` covers each row above, unchanged text, and time. Bodies of 1 MB built to be slow must finish within 5 s each; all of them together take about 3 s here. The old cookie pattern did not finish in two minutes.
- `tests/unit/report-tool.test.ts`: a request body that Chrome gives as base64 stays out of a report.
- Two rounds of Standards and Spec review through Codex. Their real findings are fixed with tests.
- `SECURITY.md` and `README.md` were read again. What they say is still true, so they are unchanged.

## Decisions for the owner to review

- **A masked base64 body stays base64.** Alternative: return it as text. Why: the result keeps the shape that Chrome gives. Undo: change `maskBase64`.
- **A body that cannot be parsed is masked as far as it can be read, not left out.** Alternative: leave it out, as reports and the side panel do. Why: an Agent often needs a broken body to find a bug. In such a body, quoted text that looks like a JSON key and value is masked too. Undo: change `maskJson`.
- **`cookie` and `cookies` objects are shown with only their values masked when they are browser cookies (they have a domain).** Any other object under these names is masked whole, as the rule on names says. Undo: `isBrowserCookie`.
- **Review findings not taken:** JSON with the same key twice, where the first holds the credential; a binary format whose bytes are all readable text and look like a form; a folded `Set-Cookie` line, which is masked more than needed; and a form value such as `foo?token=bar`, which is masked as a URL. They are rare, or cannot be told from the real case.

## Questions for the owner

These are beyond the rules, so nothing was added for them:

- Should masking cover a credential split over two results, such as two `Network.dataReceived` events or two `IO.read` calls? Each result is masked alone, so today both halves are shown.
- Should it cover event streams, XML, HTML and script bodies, and URLs inside longer text (console messages, `Link` headers) or inside another URL's parameter?
- Should it cover page storage read through `browser_cdp` (`DOMStorage` items are pairs, not named keys) and typed values in `DOM` results?
- The code also masks names with `form-key`, `csrf` and `xsrf`, which the specification's pattern does not list. Add them to the specification?
