# 13: Panel Network and Console tabs

**What to build:** The service worker captures the tab's requests and console messages independently of any Agent engine state. The Network tab has filters (URL text, Fetch/XHR, documents, errors) and a detail view with payload, headers and body; the Console tab shows messages and exceptions. Credentials are masked as in network results. Data is transient and bounded.

**Blocked by:** 11

**Status:** resolved

- [x] Filters narrow the list correctly
- [x] Detail view shows masked credentials
- [x] Console shows messages and exceptions
- [ ] Data is gone after a service worker restart
