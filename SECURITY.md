# Security

## Report a vulnerability

Report it in private: **[open a private report on GitHub](https://github.com/ducdv98/browser-pact/security/advisories/new)**. You need a GitHub account. Only you and the maintainers can read the report.

Please do not describe a vulnerability in a public issue. If GitHub does not show you the form, open an [issue](https://github.com/ducdv98/browser-pact/issues) that only asks for a private way to report, with no details.

Say which version, browser and operating system you used, what happens, and how to repeat it. Remove passwords, tokens and personal data first. There is no bug bounty and no promised response time.

## Supported versions

Only the [newest release](https://github.com/ducdv98/browser-pact/releases/latest) gets security fixes. A fix comes as a new release, not as a patch to an older one.

Automatic updates install it for you, normally within about a day of your browser running, once no Agent holds a Space. They do not run if you turned them off, or if you installed with `--dev`. Then update by hand, see [Updates](README.md#updates).

## Threat model

An Agent works in your browser, with your logins. browser-pact assumes that:

- **the Agent can be misled**, for example by text on a web page, so limits are enforced outside the Agent
- **web pages are hostile**, and may try to use browser-pact themselves
- **you must always be able to stop everything**

These are vulnerabilities. Please report them:

- An Agent reads or operates a tab outside Spaces, or operates a Space that another connected Agent holds.
- An Agent goes on after you took over, or you cannot stop it.
- A web page presses the Dock's buttons, or sends commands to browser-pact.
- An Agent uses the browser-pact tools to open a local file in the browser, to reach a folder that the [file rules](docs/Technical%20specification.md#host-file-rules) refuse, or to run a command that the [browser command rules](docs/Technical%20specification.md#cdp-policy-checked-in-the-extension-in-this-order) refuse.
- Another user account on the computer connects to browser-pact or reads its files.
- A credential that the [masking rules](docs/Technical%20specification.md#credential-masking) cover reaches the Agent unmasked through a tool that masks.
- The updater installs something that our release workflow did not build.

The [security section](docs/Technical%20specification.md#security) of the specification has every rule.

## Out of scope

- **An Agent that is misled but stays within the limits.** In its Space it can do what you can do, such as send or buy. The [README](README.md#what-an-agent-can-and-cannot-do) says how to lower this risk.
- **What a page shows, or what a script reads from it.** Masking works on network data, events, raw browser commands, reports and the side panel, not on page text, screenshots or `browser_evaluate`.
- **Secrets that the masking rules do not cover**, such as one under an unusual name. Suggest the rule in a public issue, without the secret.
- **The limits on `browser_run` scripts.** They keep a script from doing harm by mistake. They are not a security sandbox.
- **Programs that run as your own user account, or as administrator.** They can read browser-pact's files, as they can read your browser profile.
- **Other tools that your agent has**, such as a terminal.
- **Folders that you allowed** with `BROWSER_PACT_ALLOW_PATHS`, for what the file rules then permit.
- **Websites that detect the automation.** browser-pact does not hide it.
- **Flaws in the browser, in Node.js or in the program that runs your agent.** Report those to their makers, unless browser-pact makes them worse.

## Verify a release

Every release has two files: the tarball, and a signed statement (`.sigstore.json`) that says where the tarball was built. The updater checks it before it installs anything. You can check it yourself.

1. Download both files. Put the version you want in the first line.

   ```sh
   VERSION=0.0.2
   URL="https://github.com/ducdv98/browser-pact/releases/download/v$VERSION"
   curl -fLO "$URL/browser-pact-$VERSION.tar.gz"
   curl -fLO "$URL/browser-pact-$VERSION.tar.gz.sigstore.json"
   ```

2. Check them with the [GitHub CLI](https://cli.github.com), which shares no code with browser-pact. It needs no login for this.

   ```sh
   gh attestation verify "browser-pact-$VERSION.tar.gz" \
     --bundle "browser-pact-$VERSION.tar.gz.sigstore.json" \
     --repo ducdv98/browser-pact \
     --signer-workflow ducdv98/browser-pact/.github/workflows/release.yml \
     --source-ref "refs/tags/v$VERSION" \
     --deny-self-hosted-runners
   echo $?
   ```

   The last line must be `0`. Anything else means that the check failed: do not use the file.

3. Or run the check that the updater runs. It also compares every file in the tarball, and GitHub's fixed numbers for the repository and its owner, so another repository that takes over the name does not pass. In a clone of this repository, after `npm ci`, with the two files in that folder:

   ```sh
   node scripts/verify-release.mjs "v$VERSION" "browser-pact-$VERSION.tar.gz" "browser-pact-$VERSION.tar.gz.sigstore.json"
   ```

   It prints `Verified browser-pact` and the version, or fails with the reason.

To compare a version that the updater installed with the tarball you checked:

```sh
mkdir release-files
tar -xzf "browser-pact-$VERSION.tar.gz" -C release-files
diff -r release-files ~/.browser-pact/current
diff -r release-files/extension ~/.browser-pact/extension
```

Only two extra files may show up: `.browser-pact-managed` and `release.json`. browser-pact adds them when it installs.

The check proves that GitHub built the file from this repository, at that tag, with our release workflow. It does not prove that the code has no flaws. It also does not cover a version you installed with `npm run install:host`, which is built on your computer from your copy of the code.
