# 04: E2E harness tracer bullet on Linux headless

**What to build:** One e2e harness that every e2e file goes through, proven end to end by a smoke test on Linux headless in CI. The harness starts a real Chrome with a temporary profile and the built extension, registers the broker as a native host inside that temporary profile only, starts the test site, starts one or more MCP servers and connects to each as an MCP client (each one an Agent), simulates the Person with trusted input over its own test-only browser connection, and tears everything down. For this, the build produces a loadable MV3 extension (manifest from the Technical specification, our `key`, empty service worker and overlay), the broker entry point exists as a placeholder, and the MCP server starts over stdio, sends the agent instructions word for word, registers all 41 tools from the schema source, and answers every call with `INTERNAL: Not implemented in this build.`

Parent spec: `.scratch/phase-0-foundations/spec.md` (sections "Extension, broker and MCP server placeholders", "E2E harness", "Test site"; Testing seam 1).

**Blocked by:** 01, 02

**Status:** done

- [x] `npm run build` produces a loadable extension whose manifest matches the Technical specification's manifest table
- [x] `npm run mcp` starts the placeholder MCP server; it lists exactly 41 tools from the schema source and returns the not-implemented marker for every call
- [x] `npm run test-site` serves on 127.0.0.1:8765 (and `localhost` on the same port), plus 8766, 8767 and 8768; ports and the 30 s Chrome start timeout are overridable with `E2E_*` variables
- [x] The harness never uses the Person's Chrome profile or native-messaging folders; everything it writes is in temporary folders, with a temporary `BROWSER_PACT_HOME`
- [x] The harness loads the extension unpacked through its own test-only connection (current branded Chrome ignores `--load-extension`) and fails with a harness error if the loaded id is not the pinned id
- [x] The harness gives a test: several MCP clients, a tool-call helper returning parsed JSON or `CODE: message`, a Person-input helper (trusted click, keys, drag) and the test-site URLs
- [x] Harness failures (Chrome start timeout, taken port, id mismatch, crash during setup) throw a dedicated harness error type
- [x] Teardown always runs, leaves no processes or temporary folders, and keeps Chrome and broker logs of a failed file
- [x] The smoke e2e file proves: extension loaded with the pinned id; two MCP clients each list 41 tools and get the agent instructions word for word; a tool call returns the not-implemented marker; a simulated Person click reaches a test-site page; clean teardown
- [x] A second smoke case proves an unreachable Chrome binary or a taken port surfaces as the harness error type
- [ ] One Linux x86_64 headless CI job runs the e2e suite on every pull request, green

## Comments

The smoke test passed with Chrome 159.0.8154.112 on Linux ARM64 headless. This host required `E2E_CHROME_NO_SANDBOX=1`. Typecheck and workflow validation passed. Local checks covered all 41 placeholder tool responses, the default and overridden site ports, an extension ID mismatch, a missing Chrome binary, and log retention and process cleanup after an assertion failure.

The site ports are configurable with `E2E_SITE_PORT`, `E2E_FILES_PORT`, `E2E_EXTRA_PORT`, and `E2E_EXTRA_PORT_2`. `E2E_CHROME_START_TIMEOUT_MS` overrides the default of 30 seconds.

The pull-request workflow includes the Linux x86_64 headless job and failure log upload. A green run is unverified because this checkout has no pull-request run for these changes and the local host is ARM64.
