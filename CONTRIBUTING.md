# Contributing

Bug reports and fixes are welcome. Report a security problem in private, as [SECURITY.md](SECURITY.md) says, not in an issue.

## Changes

The [PRD](docs/PRD.md) and the [Technical specification](docs/Technical%20specification.md) say what version 1.0 does. A fix makes the code do what the specification says, and comes with a test that fails without it. Tests and corrections to documents are welcome too. Suggest a new feature in an [issue](https://github.com/ducdv98/browser-pact/issues), and open an issue before you start anything larger than a small fix.

## Requirements

- macOS or Linux
- Node.js 24.15 or later in the 24 series, or 26 or later
- For end-to-end tests: Chrome, see [below](#end-to-end-tests)
- Optional: ffmpeg, for the tests that make a video. Without it, they are skipped. The manual script for the demo video needs it.

## Build

```sh
npm ci
npm run build
npm run typecheck
```

`npm run build` puts the extension in `dist/extension`. To use your checkout in your own browser, install it with `npm run install:host -- --dev --browser chrome` and load that folder at `chrome://extensions`. The [Architecture design](docs/Architecture%20design.md) says where everything is, and the [glossary](GLOSSARY.md) has the words we use in code and documents.

The Firefox development build goes into `dist/extension-firefox`. It bundles the shared background as an event page and uses the shared Overview and sidebar. The background connects to the native host when it is installed. The overlay is bundled for the upcoming Firefox Shield support. Spaces, Agent controls, captures and recovery are unavailable in this build. Firefox stores checkpoints in extension-only session storage.

Build the extension before running the Firefox smoke tests with Firefox 162 or later on Linux. Set `BROWSER_PACT_FIREFOX` to the executable path. The Session holder also accepts `firefoxPath` in the state folder’s `settings.json`. The environment variable takes precedence.

```sh
systemd-run --user --scope -q -p MemoryMax=6G xvfb-run -a node --test tests/firefox/*.smoke.ts
```

## Unit tests

They need no browser.

```sh
npm test
node --test tests/unit/control.test.ts
```

The first command runs all of them, the second one file. If you change the MCP tools, also run `npm run check:tool-schemas`, which compares them with the specification.

## End-to-end tests

They start a real browser with a temporary profile, never yours. Run the file that covers your change:

```sh
npm run test:e2e -- take-over.test.ts
```

This builds the extension first. Without a file name it runs every file, one after another, which takes long.

- **Run one file at a time.** The files share fixed ports, so two runs at once break each other.
- **Use the pinned Chrome.** CI uses Chrome for Testing 159.0.8154.112, the version in `shared/chrome-version.ts`. Other versions can give other results. Download it for your system and unpack it: [Linux x86_64](https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-linux64.zip), [Linux arm64](https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux-arm64/chrome-linux-arm64.zip), [macOS, Apple silicon](https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/mac-arm64/chrome-mac-arm64.zip). On Linux it needs some system libraries; `.github/workflows/ci.yml` lists the packages for Ubuntu. Then name its program file in `E2E_CHROME_BIN`. Without that, the tests use the Chrome you have installed.

| Variable | What it does |
| --- | --- |
| `E2E_CHROME_BIN` | The browser to test: the path of its program file |
| `E2E_HEADLESS` | `1` shows no window, `0` shows one. The default is `1` on Linux and `0` on macOS |
| `E2E_CHROME_NO_SANDBOX` | `1` starts Chrome without its sandbox. Some Linux systems need it for a downloaded Chrome. The tests open only local pages |
| `E2E_LOG_DIR` | Where to keep the logs of failed tests |

## Test rules

- Write the test first, and see it fail for the right reason.
- Never skip, delete or loosen a test to make it pass. A test that cannot run on a platform is skipped there, with the reason.
- Test what a Person or an Agent can see, through the real extension, Broker and MCP server where possible. End-to-end tests start them through `tests/e2e/harness.ts`; do not add a second way.
- An end-to-end file that fails and then passes on a retry is flaky. That is a bug to report, not a pass to ignore.

## Gates

The [Roadmap](docs/Roadmap.md#phased-plan) divides the work into phases. Each ends at a gate, G0 to G7. The tests of a gate must pass on every platform in CI. G6 and G7, the last two before 1.0, also need checks by a person, such as installing on a fresh computer; they were [waived for 1.0.0](docs/Roadmap.md#phased-plan) and are not recorded as passed. A change must not break an earlier gate.

`npm run check:g5` runs the unit and end-to-end tests of G1 to G5 on your computer. It takes long; normally CI does this for you.

## Pull requests

- Open the pull request against `main`. Keep it to one change, and say what was wrong and how you tested the fix.
- CI runs the type check and all tests on Linux and macOS. A maintainer can add the `full-ci` label to test on more systems and on Brave.
- If the behaviour that a document describes changes, change the document too.
- Leave passwords, tokens, personal data and paths of your home folder out of code, tests and logs.

## Licence

browser-pact has the [MIT licence](LICENSE). By contributing, you agree that your contribution is under the same licence.

`npm run build:release` collects the licence texts of all bundled libraries in `THIRD-PARTY-NOTICES.txt` inside the release file. It fails if a library has no licence text, or a licence that is not on the list in `scripts/licence-notices.ts`.
