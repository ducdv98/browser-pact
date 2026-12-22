# 14: SECURITY, CONTRIBUTING and licence in the release

**What to build:** A security researcher can report a problem in private, a contributor knows the rules before starting, and every release carries its licence.

**Blocked by:** 13 (README and document checks)

**Status:** ready-for-agent

- [ ] SECURITY covers private reporting through GitHub, supported versions, the threat model in short, what is out of scope, and how to verify a release's provenance
- [ ] No personal email address is published
- [ ] The provenance steps are tried against a real published release
- [ ] CONTRIBUTING covers requirements, build, unit and e2e commands, the test rules, the gates and the feature freeze
- [ ] The release file contains the licence, and a test checks it
- [ ] The document checks of ticket 13 cover both files

**Note:** Turning on private vulnerability reporting is a repository setting and needs the owner's approval.
