# 03: Element resolution

**What to build:** Every target form (`@ref`, `text=`, `text="..."`, `xpath=`, `css=`/bare CSS, `x,y`) resolves through the specified search order (top document, same-origin iframes and open shadow roots up to 50 documents, then cross-site frames), visible before hidden. Errors: `ELEMENT_NOT_FOUND` (including the stale-ref message), `ELEMENT_AMBIGUOUS` with up to five safe candidates, `ELEMENT_NOT_ACTIONABLE` messages, and `BAD_REQUEST` with a hint for Playwright-only syntax.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] All target forms resolve on the test site
- [ ] Search order and visible-first rules hold
- [ ] Ambiguity candidates never leak typed values or password fields
- [ ] Error messages are verbatim from the Technical specification
- [ ] Unit `selector-errors` passes
