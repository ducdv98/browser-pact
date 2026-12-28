# Windows probes (PROTOTYPE, throwaway)

Question: can browser-pact run on Windows 10/11 x64 with plain Node and no native code?

Needs: Node 24.15 or newer installed for all users, Chrome, Edge, and an admin terminal for one step.
Copy this whole `probes` folder to `C:\Users\Public\bp-probe`, so that the second account can read it.
Every script also appends what it prints to `results.txt` there.

## Run

1. `node files.mjs`
2. `node supervisor.mjs`
3. `node pipe.mjs bench`
4. Pipe access. `node pipe.mjs serve` and follow what it prints (it needs a second account, `bpprobe`).
   Run `attack` from `bpprobe` and from your own account. The second account's window shows results
   that may not reach `results.txt`; copy them in by hand.
5. Squatting. Pick a name such as `bp-probe-squat`. As `bpprobe`: `node pipe.mjs squat bp-probe-squat`.
   Then as yourself: `node pipe.mjs serve bp-probe-squat`.
6. Native host and focus. In Chrome open `chrome://extensions`, turn on Developer mode, "Load unpacked",
   choose `extension`. Do the same in `edge://extensions`. Run `node register.mjs <id>` with the id
   shown (pass both ids if they differ). Click the extension's icon and press the three buttons.
   Do this in both browsers and paste the page text into `results.txt`.
   For button 2, also note: did your typing in Notepad stop going into Notepad? Did the taskbar flash?

## Clean up

`node register.mjs --remove`, remove both extensions, and `net user bpprobe /delete`.

## What we hope to see

| Probe | Plain Node is enough if |
|---|---|
| files | the folder, parent and grandparent cannot be moved; junctions show as links; hard links are counted; only you, SYSTEM and Administrators can read the file |
| supervisor | the child starts, is denied files and processes, and dies with its server |
| pipe | `bpprobe` cannot send anything or serve a second copy; a squatted name makes `serve` fail |
| host | the echo is intact in both browsers, and the parent chain shows the browser |
| focus | typing stays in Notepad, and the screenshot arrives |
