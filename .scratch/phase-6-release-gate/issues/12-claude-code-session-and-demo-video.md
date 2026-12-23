# 12: Claude Code session and demo video

**What to build:** A maintainer runs a real Claude Code session against an installed release in an isolated Chrome, and can make the demo video again after a visual change.

**Blocked by:** 10 (Manual script runner, Overlay visuals, Overview and Dock)

**Status:** ready-for-human (both scripts are done and proven on Linux; the two runs on a Mac are open)

- [x] The session script installs a built release, not a checkout, and does not touch the Person's own browser profile (`tests/e2e/claude-session.test.ts`)
- [x] The session covers a task, a Take over and a Give back, with a verdict for each (same file, with a stand-in for Claude Code)
- [x] The video script uses the demo shop and gives a comparable video each time (`tests/e2e/demo-video.test.ts`, `tests/unit/demo-video.test.ts`)
- [x] The video shows no personal data (only the page is recorded; the frames were looked at; the test searches the files)
- [ ] Both scripts record evidence (they do, in a temporary folder on Linux; the evidence for the gate needs the runs on a Mac)

**Note:** The session uses the owner's Claude login and may cost money.

## How it works

`npm run manual -- claude-session` (`tests/e2e/claude-session.manual.ts`):

1. Says that the session uses the Person's Claude login and may cost money.
2. Builds the release tarball from the checkout and installs it, with a Chrome of its own, in `/tmp/bp-session-*`. Automatic updates are off there, so that no published version replaces it.
3. Prints a command for a second terminal. The Person starts Claude Code with it; the script never does. Only the MCP server of the release is registered, by `--mcp-config` and `--strict-mcp-config`.
4. Gives two tasks to paste, and asks for the three verdicts.
5. At the end, or at Ctrl+C, SIGTERM or SIGHUP, ends the Claude session, Chrome and the Broker, and deletes the folder.

`CLAUDE_CONFIG_DIR` points into the folder, so settings, history and login are separate. The Claude Code documents (`authentication`, checked 2026-12-23) say that this also separates the entry in the macOS Keychain.

`npm run manual -- demo-video` (`tests/e2e/demo-video.manual.ts`, recorder in `tests/e2e/demo-video.ts`): 40 seconds, 1280x720, 25 frames a second, no sound. Every step has a fixed time; the script stops when a step starts more than half a second late. It shows the result with its captions, asks for four verdicts, and replaces the files in `site/` when all four are yes:

| File | Size | |
| --- | --- | --- |
| `site/demo.mp4` | 0.83 MB | H.264, can start before it is loaded |
| `site/demo.jpg` | 60 KB | Poster: the pointer on Take over, with the red edge |
| `site/demo.vtt` | 1 KB | English captions, placed to the left of the Dock |

For the site: `<video src="demo.mp4" poster="demo.jpg" controls muted playsinline preload="none"><track src="demo.vtt" kind="captions" srclang="en" label="English" default></video>`.

## Proof

- `tests/e2e/claude-session.test.ts`: a stand-in (`tests/e2e/fake-claude-session.ts`) takes the command line, saves settings where the real command does, and works through the installed MCP server. Take over stops it with `USER_IN_CONTROL`, and it goes on after Give back. A home folder with Chrome, Claude Code and browser-pact files is compared before and after (content, times, inode) for a finished run, a quit, SIGINT, SIGTERM, SIGHUP and SIGKILL. Without `CLAUDE_CONFIG_DIR` in the start command the test fails.
- Both scripts also ran on Linux arm64 in a real terminal with Xvfb: the video script to its end, the session script to Ctrl+C with the stand-in connected. Evidence went to a temporary folder. This is not gate evidence.
- The frames of `site/demo.mp4` were looked at: only the shop and the Dock.

Not proven: that the real `claude` accepts these flags together, its sign-in in the new folder, the Keychain, and anything on macOS. No real session was started.

## Review

Codex reviewed the diff on both axes. Fixed: a rejected video replaced the files in `site/`; a signal during the build left temporary files; a step could start late after a stalled wait; a failed write of a picture could end the script without its cleanup; the cleanup ended any program that named the folder; an API key of the terminal, or a Console login, could be used. Not changed:

- *The session does not start its browser through `harness.ts`.* The spec makes this exception: the session uses an installed release.
- *`ffprobe` may be missing while ffmpeg is there.* It is part of ffmpeg.
- *After SIGKILL the Claude session goes on.* See `## Left for the owner`. An idle session costs nothing, and the Person has it in front of them.

## Decisions for the owner to review

- **Only a subscription login.** The settings of the session have `forceLoginMethod: claudeai`, because a Console login can be kept outside the folder and can sign out the Claude login of the machine. API keys of the terminal are not passed on. To undo: remove both from `claude-session.manual.ts`.

- **A new sign-in for each session.** Alternatives: the normal settings folder, with no new sign-in, but then Claude Code writes its history and a project entry there, and hooks and plugins of the Person take part. Chosen because only this leaves their settings untouched also after SIGKILL. To undo: remove `CLAUDE_CONFIG_DIR` from `startScript`; the test then fails, as it should.
- **The Person starts Claude Code in a second terminal.** Alternative: the script starts it. Chosen so that no cost comes without their own action, and the questions stay readable.
- **The release is built from the checkout,** not downloaded, so that the evidence names the commit under test. The published release is tried by the release checks.
- **The video is in the repository, in `site/`.** At 0.83 MB it is small, the site needs no other host, and a change shows in the history. Each new version adds about that much to every clone. Alternative: a release asset; then the site depends on a release. `site/` does not count as code for the gate, so a new video does not make evidence stale.
- **A recorder of its own, with ffmpeg and no new dependency.** `browser_record` hides the Dock and the red edge, which this video must show, so the script takes Chrome's screencast itself. ffmpeg is already used for the MP4 export.
- **Captions are a separate file.** Alternative: text in the picture; many ffmpeg builds on macOS cannot draw text.
- **The Person's pointer is drawn by the script,** because Chrome does not put the mouse pointer in its pictures.
- **The Agent stops before the order** and hands off to the Person, to show that the last step is theirs.

## Left for the owner

On a Mac with Google Chrome, on the commit of the release candidate with a clean tree:

```
npm ci
npm run manual -- claude-session   # about 10 minutes, uses your Claude login, may cost money
npm run manual -- demo-video       # about 5 minutes, needs ffmpeg
npm run check:g6
```

Then commit `evidence/manual-claude-session.json`, `evidence/manual-demo-video.json` and the three files in `site/`. The video there now was made with Chromium on Linux, so its fonts differ from a Mac's.

- Sign in with the Claude subscription.
- Type `/logout` before the last verdict, and before Ctrl+C. On macOS the login of the session is in the Keychain, and deleting the folder does not remove it.
- If the script is killed with SIGKILL, end Claude yourself and delete `/tmp/bp-session-*`: the login of the session can be in it.
