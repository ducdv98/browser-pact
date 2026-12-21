# 14: Manual rehearsal: real update and forced rollback

**What to build:** Cut throwaway releases 0.0.1 and 0.0.2 from our repository, install 0.0.1, wait the 6 hours, watch it update itself to 0.0.2, then release a version whose extension does not connect and watch it roll back. Record results in the spec's gate status.

**Blocked by:** 07, 10

**Status:** ready-for-agent

- [ ] 0.0.1 to 0.0.2 update completed on a real install
- [ ] Forced rollback observed and the previous version restored
- [ ] Results written into the phase spec
