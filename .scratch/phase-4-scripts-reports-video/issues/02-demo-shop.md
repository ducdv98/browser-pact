# 02: Demo shop

**What to build:** A dependency-free in-memory store (catalog, product pages, cart, discount codes, checkout, sign-in) on the fixed demo port with four planted bugs (SHOP-12, 31, 44, 57), switchable at `/bugs`, with `DEMO_BUGS=off` and a configurable form-key expiry that `/bugs` can expire now. `npm run demo-shop` serves it.

**Blocked by:** 01

**Status:** resolved

- [ ] All four bugs reproduce and can be switched off individually and all at once
- [ ] Form key can be expired on demand from `/bugs`
- [ ] `demo-shop` unit tests pass
- [ ] Not included in the release tarball
