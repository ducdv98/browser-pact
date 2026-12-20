import { z } from 'zod';

function textLength(maximum: number, minimum = 0) {
  // Publish compatible code-point bounds, then enforce the exact UTF-16 bounds.
  const string = minimum ? z.string().min(Math.ceil(minimum / 2)) : z.string();
  return string.max(maximum)
    .refine((value) => value.length >= minimum && value.length <= maximum, {
      error: minimum
        ? `Expected ${minimum}–${maximum} UTF-16 units`
        : `Expected at most ${maximum} UTF-16 units`,
    })
    .meta({
      'x-utf16-minLength': minimum || undefined,
      'x-utf16-maxLength': maximum,
    });
}

const tabId = z.int();
const spaceId = z.int();
const snapshotScope = z.enum(['viewport', 'full_page']).default('viewport');
const snapshotOpts = {
  snapshot: z.boolean().default(false),
  snapshotScope,
};
const actionOpts = {
  waitForText: textLength(200, 1).optional(),
  waitTimeoutMs: z.int().min(100).max(60_000).default(10_000),
  requests: z.boolean().default(true),
};
const actionReceipt = 'Reports the action’s requests, modal and navigation, with an optional settled snapshot. Use waitForText to wait for text the action causes to appear. Stop on USER_IN_CONTROL. After an interrupted action, check the page before trying again.';

function tool<const Name extends string, const Shape extends z.ZodRawShape>(
  name: Name, shape: Shape, description: string,
) {
  return { name, inputSchema: z.object(shape), description };
}

export const tools = [
  tool('spaces_list', {},
    'List all Spaces and their owners, control states, and tabs. Also returns your agent key and name and the connected browser’s key and name.'),
  tool('spaces_create', {
    name: textLength(80, 1),
    url: z.string().optional(),
  }, 'Create an unfocused Space with one tab and return its summary and tabId. Choose a unique name of 1–80 UTF-16 units. Local URLs are refused.'),
  tool('spaces_close', { spaceId },
    'Close your Space and its agent-opened tabs. When the Space contains tabs opened by the person, release it and keep their tabs. Returns whether it closed or released and may include kept tabs, open tabs, or a note.'),
  tool('spaces_switch', { spaceId },
    'Focus the Space window. Returns whether the switch succeeded and may include a note.'),
  tool('spaces_rename', { spaceId, name: textLength(80, 1) },
    'Rename the Space with a unique name of 1–80 UTF-16 units and return its summary.'),
  tool('space_claim', { spaceId },
    'Claim a Space only when the person asks. A Space the person took over cannot be claimed.'),
  tool('space_release', { spaceId },
    'Give up ownership of this Space and leave its tabs open for the person.'),
  tool('space_handoff', { spaceId, reason: textLength(200) },
    'Unblock the person’s input and show “Need your action” in the Dock with a reason of up to 200 UTF-16 units.'),
  tool('space_resume', { spaceId },
    'Resume control after your own hand-off.'),
  tool('space_wait_for_control', {
    spaceId,
    timeoutMs: z.int().min(0).max(600_000).default(60_000),
  }, 'Wait up to timeoutMs for control without claiming the Space. Returns inControl and the Space.'),
  tool('space_status', { spaceId, text: textLength(120) },
    'Set the Space status shown in the Dock and Overview, up to 120 UTF-16 units. Returns ok.'),
  tool('space_mark_error', { spaceId, message: textLength(300) },
    'Show a failure on the Space, up to 300 UTF-16 units, and return its summary.'),

  tool('browser_tabs', {
    action: z.enum(['list', 'new', 'close', 'select', 'adopt']),
    spaceId: spaceId.optional(),
    tabId: tabId.optional(),
    url: z.string().optional(),
  }, 'List or open tabs using spaceId. Close, select, or adopt a tab using tabId. Omitting the ID required for the chosen action returns BAD_REQUEST.'),
  tool('browser_navigate', {
    tabId,
    url: z.string().optional(),
    reload: z.boolean().optional(),
    ignoreCache: z.boolean().optional(),
    waitUntil: z.enum(['load', 'commit', 'none']).default('load'),
    timeoutMs: z.int().max(120_000).default(30_000),
    waitFor: z.string().optional(),
    ...snapshotOpts,
  }, 'Navigate to url or reload the tab. Supply exactly one. Local URLs are refused. Choose when to finish and optionally wait for a visible selector and take a snapshot. Returns the URL, title, load state, and status or selector match when available. A reload appears as “Reload the page” in a report.'),
  tool('browser_wait', {
    tabId,
    delayMs: z.int().min(0).max(120_000).optional(),
    selector: z.string().optional(),
    state: z.enum(['visible', 'attached', 'hidden']).optional(),
    text: z.string().optional(),
    textGone: z.string().optional(),
    urlIncludes: z.string().optional(),
    function: z.string().optional(),
    networkIdleMs: z.int().optional(),
    load: z.boolean().optional(),
    timeoutMs: z.int().max(120_000).default(10_000),
    ...snapshotOpts,
  }, 'Wait until all supplied conditions hold, checking every frame. A JavaScript condition may be async and succeeds on a truthy result. Stops immediately with USER_IN_CONTROL if the person takes over.'),

  tool('browser_snapshot', {
    tabId,
    scope: snapshotScope,
    maxLines: z.int().min(50).max(5000).optional(),
    root: z.string().optional(),
  }, 'Read an accessibility snapshot with stable element refs. Use root to capture the subtree of an element or iframe by ref or selector.'),
  tool('browser_screenshot', {
    tabId,
    fullPage: z.boolean().default(false),
    target: z.string().optional(),
    format: z.enum(['png', 'jpeg', 'webp']),
    quality: z.int().min(1).max(100).optional(),
    path: z.string().optional(),
    overwrite: z.boolean().optional(),
    inline: z.boolean().optional(),
    includeOverlay: z.boolean().default(false),
    hiDpi: z.boolean().default(false),
  }, 'Capture the viewport, full page or a target in CSS pixels unless hiDpi is enabled. Pinch zoom is captured as shown. Include the overlay only when requested. A path saves the image without returning it inline unless inline is true. Large images without a path go to ~/.browser-pact/captures. Metadata includes MIME type, bytes, saved path, viewport, content size, clip, full-page flag, scale in image pixels per CSS pixel, and any note.'),
  tool('browser_evaluate', {
    tabId,
    expression: z.string().optional(),
    file: z.string().optional(),
    frameId: z.string().optional(),
    awaitPromise: z.boolean().default(true),
    timeoutMs: z.int().max(120_000).optional(),
  }, 'Evaluate a JavaScript expression or an absolute .js, .mjs or .cjs file of at most 1 MB in the tab or specified frame. Supports top-level await and awaits returned promises by default. Returns the JSON value or exception without filtering the output.'),
  tool('browser_network', {
    tabId,
    action: z.enum(['list', 'get', 'clear']).default('list'),
    requestId: z.string().optional(),
    urlIncludes: z.string().optional(),
    type: z.string().optional(),
    status: z.int().optional(),
    failedOnly: z.boolean().optional(),
    includeBody: z.boolean().default(true),
    limit: z.int().max(400).default(50),
  }, 'List, inspect, or clear network traffic captured since the tab was first used. Credentials are masked.'),
  tool('browser_console', {
    tabId,
    level: z.string().optional(),
    sinceSeq: z.int().optional(),
    limit: z.int().max(400).default(100),
  }, 'Read console messages, exception stacks, and log entries. Filter by level or sequence number.'),
  tool('browser_events', {
    tabId,
    methodPrefix: z.string().optional(),
    sinceSeq: z.int().optional(),
    limit: z.int().max(500).default(50),
  }, 'Read masked events from domains enabled through browser_cdp. Returns latestSeq and events.'),
  tool('browser_frames', { tabId },
    'List the frame tree, including out-of-process iframes and their CDP session IDs. Each iframe includes its owner @ref, a readable ownerElement selector, and name.'),

  tool('browser_click', {
    tabId,
    target: z.string(),
    button: z.enum(['left', 'right', 'middle']),
    clickCount: z.int().min(1).max(3),
    force: z.boolean().default(false),
    humanlike: z.boolean().default(false),
    label: textLength(60).optional(),
    ...actionOpts,
    ...snapshotOpts,
  }, `Glide the cursor to the target and click with real mouse input. The target must be the top hit unless force is true. Reports navigation, popups, dialogs, disabled state, and toggled state when applicable. ${actionReceipt}`),
  tool('browser_hover', { tabId, target: z.string(), label: z.string().optional() },
    'Move the mouse to the target.'),
  tool('browser_select', {
    tabId,
    target: z.string(),
    values: z.union([z.string(), z.array(z.string()).min(1).max(100)]),
    force: z.boolean(),
    label: z.string().optional(),
    ...actionOpts,
    ...snapshotOpts,
  }, `Choose one or more values or visible labels in a native <select>. For a custom dropdown, click it and then click the option. ${actionReceipt}`),
  tool('browser_type', {
    tabId,
    text: z.string(),
    target: z.string().optional(),
    clear: z.boolean().default(false),
    submit: z.boolean().default(false),
    slowly: z.boolean().default(false),
    label: z.string().optional(),
    ...actionOpts,
    ...snapshotOpts,
  }, `Type into the focused field, clicking a target first when supplied. Stops with an error if focus moved. Use slowly for per-key input in canvas editors. Returns the capped field value or null and receivedBy when another element took the text. ${actionReceipt}`),
  tool('browser_press', {
    tabId,
    keys: z.string(),
    repeat: z.int().min(1).max(50),
    ...actionOpts,
    ...snapshotOpts,
  }, `Press a key or chord such as Enter, Shift+Tab, or ControlOrMeta+a. Repeat 1–50 times. ${actionReceipt}`),
  tool('browser_scroll', {
    tabId,
    target: z.string().optional(),
    dx: z.number().default(0),
    dy: z.number().default(600),
    label: z.string().optional(),
  }, 'Send real wheel input at the target or viewport centre and return when scrolling stops.'),
  tool('browser_drag', {
    tabId,
    from: z.string(),
    to: z.string(),
    label: z.string().optional(),
    ...actionOpts,
    ...snapshotOpts,
  }, `Drag between targets with pointer input or native HTML5 drag and drop. Returns kind as pointer or html5. ${actionReceipt}`),
  tool('browser_dialog', { tabId, accept: z.boolean(), promptText: z.string().optional() },
    'Accept or dismiss an alert, confirmation or prompt. Supply promptText to answer a prompt.'),
  tool('browser_upload', {
    tabId,
    target: z.string(),
    files: z.array(z.string()).min(1).max(20),
    label: z.string().optional(),
  }, 'Upload 1–20 absolute file paths to a file input, or click a chooser-opening button and answer the chooser. Host file rules apply.'),
  tool('browser_downloads', {
    spaceId,
    action: z.enum(['list', 'wait', 'save']),
    downloadId: z.int().optional(),
    sinceMs: z.int().optional(),
    timeoutMs: z.int().min(0).max(600_000).default(30_000),
    path: z.string().optional(),
    overwrite: z.boolean().optional(),
  }, 'List Space downloads, wait for an ID or the newest download since sinceMs (the last 15 seconds by default), or copy a download to a guarded path. Set overwrite to replace an existing file.'),

  tool('browser_run', {
    tabId,
    file: z.string().optional(),
    script: textLength(100_000).optional(),
    args: z.json().optional(),
    timeoutMs: z.int().min(1000).max(600_000).default(120_000),
    maxSteps: z.int().min(1).max(5000).default(1000),
    ...snapshotOpts,
  }, 'Run a script file or up to 100,000 UTF-16 units of inline script using the browser script API. Pass optional JSON args. A failed run includes a snapshot unless paused.'),
  tool('browser_report', {
    tabId,
    action: z.enum(['start', 'step', 'note', 'update', 'get', 'export']),
    title: textLength(200).optional(),
    bugId: textLength(60).optional(),
    environment: textLength(300).optional(),
    preconditions: z.array(textLength(300)).max(20).optional(),
    expected: textLength(1000).optional(),
    actual: textLength(1000).optional(),
    attempts: z.object({ reproduced: z.int(), total: z.int() }).optional(),
    hypothesis: textLength(2000).optional(),
    step: textLength(200).optional(),
    how: textLength(1000).optional(),
    expect: textLength(500).optional(),
    requestId: z.string().optional(),
    purpose: textLength(300).optional(),
    fields: z.array(z.object({
      name: textLength(100),
      expected: z.string().optional(),
      actual: z.string().optional(),
      note: textLength(300).optional(),
    })).max(20).optional(),
    note: textLength(1000).optional(),
    dir: z.string().optional(),
  }, 'Build a repro report on this tab. Start with a title, call step before each step, and use note to describe key requests by requestId or add a plain note. Update the report with fields, attempt counts or a hypothesis, get the Markdown draft, or export Markdown, JSON, and step screenshots to a guarded directory.'),
  tool('browser_record', {
    tabId: tabId.optional(),
    action: z.enum(['start', 'stop', 'status', 'export']),
    live: z.boolean().optional(),
    maxMinutes: z.number().min(0.1).max(15).optional(),
    recording: z.string().optional(),
    format: z.enum(['html', 'mp4', 'gif']).optional(),
    skipIdle: z.boolean().optional(),
    maxIdleMs: z.int().min(300).max(10_000).optional(),
  }, 'Start, stop, inspect, or export a tab recording. Live mode includes the cursor and labels. Recording stops at maxMinutes or 400 MB. Export an HTML player or render MP4 or GIF, which requires an installed video encoder and returns FFMPEG_MISSING when it is unavailable.'),

  tool('browser_intercept', {
    tabId,
    action: z.enum(['add', 'remove', 'list', 'clear']),
    urlPattern: z.string().optional(),
    block: z.boolean().optional(),
    status: z.int().optional(),
    body: z.string().optional(),
    contentType: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    ruleId: z.string().optional(),
  }, 'Add, remove, list, or clear Fetch rules to mock or block requests matched by a URL glob. Rules include the tab’s cross-site iframes and are lifted while the person has control.'),
  tool('browser_emulate', {
    tabId,
    device: z.string().optional(),
    width: z.int().optional(),
    height: z.int().optional(),
    deviceScaleFactor: z.number().optional(),
    mobile: z.boolean().optional(),
    userAgent: z.string().optional(),
    touch: z.boolean().optional(),
    colorScheme: z.enum(['light', 'dark']).optional(),
    offline: z.boolean().optional(),
    reset: z.boolean().optional(),
  }, 'Set or reset tab device emulation. Presets are iPhone 15 (393×852, DPR 3), Pixel 8 (412×915, DPR 2.625), iPad (820×1180, DPR 2), and Desktop 1440 (1440×900, DPR 1). The mobile presets have matching user agents. A device without a user agent uses the browser’s own. With a width and height, omitted touch follows mobile.'),
  tool('browser_trace', {
    tabId,
    action: z.enum(['start', 'stop']),
    categories: z.string().optional(),
    path: z.string().optional(),
    overwrite: z.boolean().optional(),
  }, 'Start or stop a Chrome performance trace. Saves trace JSON and a metrics summary, by default under ~/.browser-pact/captures. If the destination already exists and overwrite is false, the trace keeps running for a retry. If saving fails after the trace ends, the result is saved in captures with a warning.'),
  tool('browser_debug', {
    tabId,
    action: z.enum(['enable', 'disable', 'set_breakpoint', 'remove_breakpoint', 'pause', 'resume',
      'step_over', 'step_into', 'step_out', 'state', 'evaluate']),
    url: z.string().optional(),
    urlRegex: z.string().optional(),
    line: z.int().min(1).optional(),
    column: z.int().optional(),
    condition: z.string().optional(),
    breakpointId: z.string().optional(),
    expression: z.string().optional(),
  }, 'Control the tab’s JavaScript debugger, including breakpoints and stepping. State returns call frames and locals. Evaluate runs on the top paused frame. Lines are 1-based.'),
  tool('browser_cdp', {
    tabId,
    method: z.string().regex(/^[A-Z][A-Za-z]+\.[a-z][A-Za-z]+$/),
    params: z.looseObject({}).default({}),
    sessionId: z.string().optional(),
  }, 'Call a CDP method permitted by policy. Input commands go through the input gate. Results are masked, and emitted events can be read through browser_events.'),
  tool('browser_capabilities', { tabId },
    'Probe which CDP domains work on this tab and whether the input gate is available. Times out after 60 seconds.'),
] as const;

export const agentInstructions = `browser-pact drives the user's real Google Chrome through agent Spaces (dedicated windows), with explicit human/agent control.
Rules:
- Work inside a Space you own. Create one per user goal (spaces_create) and keep using its spaceId; it starts with one tab.
- Prefer browser_snapshot (accessibility tree with @refs) to choose targets, then act with browser_click/browser_type using @refs. Use screenshots for visual checks and canvas-like pages. To read data from a page (table rows, values), use browser_evaluate or browser_run rather than screenshots.
- Selectors (CSS, text=, xpath=) and snapshots reach into iframes: the top document is searched first, then iframes. text=File matches any element whose text contains "file", in any case (when several do and one says just "File", that one); text="File" matches the whole text exactly, case-sensitive.
- Pages often keep changing after load. To wait for an element, pass waitFor to browser_navigate or use browser_wait with a selector; do not guess with fixed delays.
- SPACE_CLOSED or TAB_CLOSED means the Space or tab is gone (the message says who closed it). Do not retry on it; tell the user or create a new Space. A tab that closed itself after starting a download says so: get the file with browser_downloads.
- For many steps or repeated flows (test suites, filling many forms, checking many pages, or a multi-step task in a heavy web app), write a script file once and run it with browser_run instead of one tool call per step; it returns only what the script returns. Re-run the same file after fixing it.
- Use browser_select for native <select> dropdowns, not browser_evaluate.
- Pass snapshot: true to browser_click, browser_type, browser_select, browser_press, browser_drag, browser_navigate or browser_wait when you need to see the page after the action, instead of a separate browser_snapshot call. On big pages, pass root to browser_snapshot (the panel or iframe you work in) to keep it small; refs keep their numbers across snapshots.
- To wait for something to finish when you do not know the final wording, use browser_wait with textGone (e.g. "Running...").
- To confirm an action worked, pass waitForText (for example "Saved") to browser_click, browser_type, browser_select, browser_press or browser_drag: it waits for that text to appear because of the action, not text already on the page. Their results also list the requests the page made (method, URL, status; analytics and telemetry only as a count, and requests: false leaves the list out), an HTML modal the action opened (modal: its name and buttons), and navigated: "same-document" when an app changed its route without loading a new page. Action results include url and title only when they changed since you last saw them.
- A USER_IN_CONTROL error is a hard stop: the human took over. Do not retry or route around it. Tell the user, and resume only after they give control back (space_wait_for_control can wait for that).
- A TIMEOUT from browser_click, browser_type, browser_press or browser_drag means none of its input reached the page, so retrying is safe, unless the message says "The action ran": then only its waitForText timed out, the action happened, and repeating it would do it twice; check the page instead. INPUT_INTERRUPTED means some of the input reached the page (the message says how much): check the page before you act again.
- When the user must act (login without provided credentials, CAPTCHA, 2FA, permission prompts), call space_handoff with a short reason, end your turn, and resume later with space_resume.
- A CERT_ERROR (untrusted certificate, Chrome's "Privacy error" page) cannot be bypassed from the extension: hand off so the user clicks "Proceed" once, then navigate again.
- INPUT_BLOCKED means Chrome held the input back and the page did not get it, most likely because a browser dialog covers the tab (an HTTP sign-in prompt, a password breach warning), which page screenshots do not show. Hand off so the user closes it. Then retry if the message says to; when it says earlier input of the action went out first (or may have), check the page and do only what is missing.
- To show a person how to reproduce a bug (QC, another developer), build a report while you reproduce it: browser_report start, then step before each step (in plain words a person can follow), note the key requests by requestId (what the API does, expected vs actual), then export. It writes report.md with screenshots and cURL.
- To show it as a video too, browser_record start before the first step and stop after the last; export html gives a player page with the steps and requests as captions (mp4 or gif need ffmpeg: if it is missing, ask the user before installing anything).
- Use browser_cdp for anything the higher-level tools do not cover. Profile-wide cookie/cache operations are denied by design.
- When finished, close the Space with spaces_close (user-opened tabs are protected and kept).`;
