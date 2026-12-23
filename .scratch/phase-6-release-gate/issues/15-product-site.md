# 15: Product site and its manual script

**What to build:** A Person sees on one page what browser-pact does and that they stay in control, and can go on to install it.

**Blocked by:** 12 (Claude Code session and demo video), 13 (README and document checks)

**Status:** ready-for-human (the page, its tests and its script are done; the run on a Mac and publishing are open)

- [x] Static HTML and CSS with little script, no framework and no build step (`site/index.html`, `site.css`, `site.js`)
- [x] It shows Take over in the demo video or a picture (the poster, the video, and a sample Dock; `tests/e2e/site.test.ts` checks that nothing covers the Dock in the video)
- [x] It links to install, source, security policy and releases (`tests/unit/site.test.ts`)
- [x] It works at phone and desktop width, by keyboard, and in light and dark themes (`tests/e2e/site.test.ts`, 360 and 1280 px; screenshots were looked at)
- [x] It makes no third-party request and has no analytics; a test checks this (both files)
- [ ] The seventh manual script opens the site at both widths and records a verdict (`tests/e2e/site.manual.ts` does so on Linux; the evidence for the gate needs the run on a Mac)
- [ ] It is published on GitHub Pages only after the owner approves (prepared in `.github/workflows/site.yml`; not started, Pages is off)

## How it works

The page looks like a page in a Space: it has the red edge and the dots. A sample Dock on it changes the edge with Take over, Give back, Pause and Resume, and says that no Agent is running. Without script the page is complete but has no sample Dock, and the video has the browser's own controls.

A Content-Security-Policy in the page lets it load only its own files. All paths are relative; the test serves it under `/browser-pact/`.

## Proof

- Each of these changes to the page made a test fail: a stylesheet from another host, a missing captions file, a wide code block, no focus ring, autoplay, a link to a heading that does not exist, the focus on the video.
- The script ran to its end on Linux arm64 in a pseudo-terminal with Xvfb, with every question answered by a program. That proves the script, not the page; its evidence was deleted.

## Review

Codex reviewed the diff on both axes, and the finished state once more. Fixed: the page did not say that the edge is hidden during a recording; the text under the video left out its end; tests did not cover Resume, the link to the install steps and a second trigger of the workflow; no point for the video on a phone.

Found afterwards in the browser: Chrome keeps its controls over the Dock while the video has the focus. The focus now stays on the page's own button.

The last review found, and these are fixed: a paused video had the controls over the Dock again; captions were too small on a phone; large text did not fit at 360 px; the text on recordings and under the video was not exact.

Not changed:

- *Everyone who may write to the repository can start the workflow.* GitHub works this way. A required reviewer closes it, see the steps for the owner.
- *The test server answers a reversed byte range wrongly.* No browser sends one.
- *The page does not say Space and Agent client.* It is for a person who does not know the words; the README explains them.
- *Two minutes, and the overview as a way back, need more detail.* The page says what the README says.
- *The sample Dock is more than the ticket asks.* See the decisions.

## Decisions for the owner to review

- **A sample Dock on the page.** Alternative: only the video. Chosen because a visitor understands Take over by pressing it. To undo: remove `.try` from `index.html` and the first part of `site.js`.
- **A workflow that only a maintainer can start, on `main`.** GitHub Pages can publish a branch only from its root or `docs/`, not from `site/`. Alternative: a `gh-pages` branch, pushed by hand. To undo: delete `site.yml` and its test.
- **System fonts.** Alternative: a font file, with its licence and more to load.
- **No preview picture for links in chats.** It needs the full address of the published site. It can be added after publishing.

## Left for the owner

The manual script, on a Mac with Google Chrome, on the commit of the release candidate with a clean tree (about 10 minutes):

```
npm ci
npm run manual -- site
npm run check:g6
```

Then commit `evidence/manual-site.json`. The point about links needs `SECURITY.md` and the new README on `main`.

To publish, after this is merged to `main`:

1. In the repository settings, open Pages and choose GitHub Actions as the source.
2. In Settings, Environments, `github-pages`, a required reviewer can be added, so that each run needs an approval.
3. Under Actions, choose Publish site, then Run workflow on `main`.
4. Open the address that the run shows. A change to the site needs step 3 again.

To take it down: Settings, Pages, Unpublish site.
