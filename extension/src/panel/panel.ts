import { PANEL_PORT } from './messages.ts';
import type { PanelControl, PanelRequest, PanelState, PanelTraffic, PanelUpdate } from './messages.ts';
import { consoleView } from './console.ts';
import { networkView } from './network.ts';

const empty = document.getElementById('empty')!;
const space = document.getElementById('space')!;
const name = document.getElementById('space-name')!;
const address = document.getElementById('tab-address')!;
const content = document.createElement('div');
content.dataset.testid = 'panel-content';

const tabs = ['repro', 'network', 'console', 'controls'] as const;
type PanelTab = typeof tabs[number];
const views = new Map(tabs.map((tab) => [
  tab, (document.getElementById(tab) as HTMLTemplateElement).content.firstElementChild!,
]));
const controls = views.get('controls')!;
const status = controls.querySelector('#control-status')!;
const actions: PanelControl[] = ['take-over', 'pause', 'resume', 'give-back', 'stop'];
const buttons = actions.map((action) => ({
  action, button: controls.querySelector<HTMLButtonElement>(`[data-testid="panel-${action}"]`)!,
}));

let selected: PanelTab = 'controls';
let current: PanelState | null = null;
let connection: chrome.runtime.Port;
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

function render(state: PanelState | null, traffic?: PanelTraffic) {
  const changedTab = state?.tabId !== current?.tabId;
  current = state;
  network.update(traffic?.network ?? [], traffic?.detail, changedTab);
  updateConsole(traffic?.console ?? []);
  empty.hidden = state !== null;
  space.hidden = state === null;
  name.textContent = state?.spaceName ?? '';
  address.textContent = state?.address ?? '';
  address.hidden = !state?.address;
  status.textContent = state?.status ?? '';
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
