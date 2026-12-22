# 16: Focus guard in a real GNOME Wayland session

**What to build:** On a real GNOME desktop, a Space opens behind the Person's window, and their own focus setting is unchanged afterwards.

**Blocked by:** 05 (`check:g6` and the evidence format)

**Status:** ready-for-human

- [ ] A Space opened while the Person types in another window does not take the focus
- [ ] The Person's `focus-new-windows` value is the same before and after, also when the Broker is killed during the change
- [ ] With the focus guard turned off in the settings, the desktop setting is never touched
- [ ] The Agent can click, type and take a screenshot in the covered Space
- [ ] The result is recorded as evidence; each defect gets a test and a fix

**Note:** Needs the owner's GNOME Wayland machine. An Agent can prepare the steps and the evidence command.
