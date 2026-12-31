import { debuggerAvailable } from '#extension-platform';
import { MAX_GIVE_BACK_NOTE_CHARS } from '../../../shared/protocol.ts';
import type { PanelAction } from '../../../shared/protocol.ts';
import { PANEL_PORT } from './messages.ts';
import type { PanelControl, PanelRequest, PanelState, PanelTraffic, PanelUpdate } from './messages.ts';
import { consoleView } from './console.ts';
import { networkView } from './network.ts';
import { pointerDraft } from './pointer-draft.ts';
import { renderRepro } from './repro.ts';

const empty = document.getElementById('empty')!;
// Firefox has only the Controls: the other views read what Chrome's debugger tells.
if (!debuggerAvailable) document.querySelector<HTMLElement>('.panel-header nav')!.hidden = true;
const space = document.getElementById('space')!;
const name = document.getElementById('space-name')!;
const address = document.getElementById('tab-address')!;
const unread = document.getElementById('give-back-unread')!;
const content = document.createElement('div');
content.dataset.testid = 'panel-content';

const tabs = ['repro', 'network', 'console', 'controls'] as const;
type PanelTab = typeof tabs[number];
const views = new Map(tabs.map((tab) => [
  tab, (document.getElementById(tab) as HTMLTemplateElement).content.firstElementChild!,
]));
const controls = views.get('controls')!;
const status = controls.querySelector('#control-status')!;
const note = controls.querySelector<HTMLElement>('#give-back-note')!;
const draft = note.querySelector('textarea')!;
draft.maxLength = MAX_GIVE_BACK_NOTE_CHARS;
const recordingControls = controls.querySelector<HTMLElement>('#recording-controls')!;
const elapsed = recordingControls.querySelector('output')!;
const stopRecording = recordingControls.querySelector<HTMLButtonElement>('[data-testid="stop-recording"]')!;
const repro = views.get('repro')!;
const report = repro.querySelector('#repro-report')!;
const clipboardStatus = repro.querySelector<HTMLElement>('#clipboard-status')!;
const copyReport = repro.querySelector<HTMLButtonElement>('[data-testid="copy-bug-report"]')!;
const saveReport = repro.querySelector<HTMLButtonElement>('[data-testid="save-as-evidence"]')!;
const actions: PanelControl[] = ['take-over', 'pause', 'resume', 'give-back', 'stop'];
const buttons = actions.map((action) => ({
  action, button: controls.querySelector<HTMLButtonElement>(`[data-testid="panel-${action}"]`)!,
}));

let selected: PanelTab = 'controls';
let current: PanelState | null = null;
let connection: chrome.runtime.Port;
let recordingTimer: ReturnType<typeof setInterval> | undefined;
const renderPointers = pointerDraft(controls.querySelector('#give-back-pointers')!, (request) => connection.postMessage(request));
draft.addEventListener('input', (event) => {
  if (!event.isTrusted || current?.giveBackDraft === undefined) return;
  const request: PanelRequest = { type: 'give-back-draft', tabId: current.tabId, text: draft.value };
  connection.postMessage(request);
});
const network = networkView(views.get('network')!, (id) => {
  if (!current) return;
  const request: PanelRequest = { type: 'network-detail', tabId: current.tabId, id };
  connection.postMessage(request);
});
const updateConsole = consoleView(views.get('console')!);

for (const tab of tabs) {
  const button = document.querySelector<HTMLButtonElement>(`[data-testid="panel-${tab}"]`)!;
  button.addEventListener('click', (event) => {
    if (!event.isTrusted || !current || selected === tab) return;
    document.querySelector(`[data-testid="panel-${selected}"]`)!.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    selected = tab;
    content.replaceChildren(views.get(tab)!);
  });
}

for (const { action, button } of buttons) {
  button.addEventListener('click', (event) => {
    if (!event.isTrusted || !current?.actions.includes(action)) return;
    const request: PanelRequest = { type: 'control', tabId: current.tabId, action };
    connection.postMessage(request);
  });
}

let nextCopy = 0;
let pendingCopy: { id: number; chunks: string[]; timer: ReturnType<typeof setTimeout> } | undefined;

function clearCopy() {
  clearTimeout(pendingCopy?.timer);
  pendingCopy = undefined;
}

function copyFailed(id: number) {
  if (pendingCopy?.id === id) {
    clearCopy();
    clipboardStatus.textContent = 'Could not copy the bug report.';
    clipboardStatus.hidden = false;
  }
}

copyReport.addEventListener('click', (event) => {
  if (!event.isTrusted || !current?.report) return;
  clearCopy();
  clipboardStatus.hidden = true;
  const id = ++nextCopy;
  pendingCopy = { id, chunks: [], timer: setTimeout(() => copyFailed(id), 30_000) };
  const request: PanelRequest = { type: 'copy-report', tabId: current.tabId, id };
  connection.postMessage(request);
});

function sendEvidence(action: PanelAction, event: MouseEvent) {
  if (!event.isTrusted || !current) return;
  if (action === 'save-report' ? !current.report : !current.recording) return;
  const request: PanelRequest = { type: 'evidence', tabId: current.tabId, action };
  connection.postMessage(request);
}

saveReport.addEventListener('click', (event) => sendEvidence('save-report', event));
stopRecording.addEventListener('click', (event) => sendEvidence('stop-recording', event));

function updateElapsed() {
  const startedAt = current?.recording?.startedAt;
  if (startedAt === undefined) {
    elapsed.value = '';
    return;
  }
  const seconds = Math.max(0, Math.floor((performance.timeOrigin + performance.now() - startedAt) / 1000));
  elapsed.value = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function render(state: PanelState | null, traffic?: PanelTraffic) {
  const changedTab = state?.tabId !== current?.tabId;
  const changedReport = changedTab || state?.report?.revision !== current?.report?.revision;
  const changedRecording = state?.recording?.startedAt !== current?.recording?.startedAt;
  current = state;
  if (changedTab || !state?.report) clearCopy();
  if (changedReport) {
    renderRepro(report, state?.report?.report);
    if (state?.report?.shortened) {
      const notice = document.createElement('p');
      notice.textContent = 'Preview shortened. Copy bug report includes the full Markdown.';
      report.append(notice);
    }
    clipboardStatus.hidden = true;
  }
  copyReport.disabled = saveReport.disabled = !state?.report;
  if (changedRecording) {
    clearInterval(recordingTimer);
    recordingTimer = state?.recording ? setInterval(updateElapsed, 1000) : undefined;
    recordingControls.hidden = !state?.recording;
    updateElapsed();
  }
  network.update(traffic?.network ?? [], traffic?.detail, changedTab);
  updateConsole(traffic?.console ?? []);
  empty.hidden = state !== null;
  space.hidden = state === null;
  name.textContent = state?.spaceName ?? '';
  address.textContent = state?.address ?? '';
  address.hidden = !state?.address;
  unread.hidden = !state?.giveBackUnread;
  status.textContent = state?.status ?? '';
  status.setAttribute('data-tone', state?.statusTone ?? '');
  note.hidden = state?.giveBackDraft === undefined;
  renderPointers(state);
  if (changedTab || note.hidden || draft !== document.activeElement) draft.value = state?.giveBackDraft ?? '';
  for (const { action, button } of buttons) button.hidden = !state?.actions.includes(action);

  if (!state) content.remove();
  else if (!content.isConnected) {
    content.replaceChildren(views.get(selected)!);
    space.append(content);
  }
}

function connect() {
  const port = chrome.runtime.connect({ name: PANEL_PORT });
  connection = port;
  port.onMessage.addListener((message: PanelUpdate) => {
    if (message.type === 'state') render(message.state, message.traffic);
    else if (pendingCopy?.id === message.id && current?.tabId === message.tabId) {
      pendingCopy.chunks.push(message.chunk);
      if (message.done) {
        const markdown = pendingCopy.chunks.join('');
        void navigator.clipboard.writeText(markdown).then(() => {
          if (pendingCopy?.id === message.id) clearCopy();
        }).catch(() => copyFailed(message.id));
      }
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    render(null);
    setTimeout(connect, 1_000);
  });
  // The native panel can resolve its containing window from its own context.
  void chrome.windows.getCurrent().then(({ id }) => {
    if (id === undefined) return render(null);
    const request: PanelRequest = { type: 'watch', windowId: id };
    port.postMessage(request);
  }).catch(() => render(null));
}

connect();
