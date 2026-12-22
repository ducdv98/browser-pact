# 21: Credential masking in multipart and base64 bodies

**What to build:** A password or token that the Technical specification's "Credential masking" rules cover never reaches an Agent through a tool that masks, whatever the encoding of the body it travels in. Found while SECURITY.md was written: `browser_network` does not mask passwords in multipart form bodies, nor in response bodies that Chrome returns base64-encoded.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Each rule under "Credential masking" is checked against every tool and place that masks, and has a verdict
- [ ] Passwords and tokens in multipart form fields are masked
- [ ] Text bodies that come base64-encoded are masked, and binary bodies stay intact
- [ ] Each fix starts with a failing test, one of them end to end through `browser_network`
- [ ] Masking stays fast on large bodies and does not change text that holds no credential
