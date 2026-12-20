# 01: Repository skeleton, product identity and unit CI

**What to build:** A maintainer can clone the repository, run one command to typecheck everything and one command to run unit tests, and every pull request runs both on macOS and Linux. The product identity is fixed once in a shared module that the extension, broker and MCP server can all import: product name, native host name `dev.browser_pact.broker`, MCP server name `browser-pact`, state folder `~/.browser-pact` overridden by `BROWSER_PACT_HOME`, the `BROWSER_PACT_` env prefix, and the extension's public key with the id it pins. The key pair is generated once; the private key stays outside the repository.

Parent spec: `.scratch/phase-0-foundations/spec.md` (sections "Repository and stack", "Product identity").

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The package is an ES module, private, with `engines.node` `^24.15.0 || >=26`; runtime and dev dependencies are only those the Technical specification lists
- [x] Node files run unchanged with Node type stripping (TypeScript settings allow erasable syntax only)
- [x] `npm run typecheck` runs `tsc` over the whole repository and passes
- [x] `npm test` runs `node --test` over the unit test files and passes in under a minute
- [x] The shared identity module has no runtime dependencies and holds every identity value above
- [x] A unit test proves the recorded extension id derives from the committed public key
- [x] A unit test proves the state folder defaults to `~/.browser-pact` and honours `BROWSER_PACT_HOME`
- [x] The private extension key is not in the repository; where the maintainer keeps it is stated in the ticket's comments
- [ ] A GitHub Actions workflow runs typecheck and unit tests on macOS and Linux on every pull request, both green
- [x] No empty files are created for modules of later phases

## Comments

The private extension key is stored outside the repository at `~/.browser-pact-keys/extension-private.pem`.

The pull-request workflow is configured for macOS and Linux. Hosted results are pending the first pull request with these changes.
