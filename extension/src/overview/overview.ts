import { noticesAvailable, panelOpensByClick } from '#extension-platform';
import { activeTab, cardModel, filterCounts, matchesFilter } from './cards.ts';
import type { CardFilter, OverviewSpace } from './cards.ts';
import { OVERVIEW_PORT } from './messages.ts';
import type {
  HandoffNoticeRequest, HandoffNoticeResult, OverviewAction, OverviewActionResult, OverviewRecoveryAction,
  OverviewRequest, OverviewSavedResult, OverviewUpdate, SavedSpaceSummary,
} from './messages.ts';

const previewInterval = 2_500;
const reconnectInterval = 500;
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const hook = <T extends HTMLElement = HTMLElement>(root: ParentNode, name: string) =>
  root.querySelector<T>(`[data-testid="${name}"]`)!;

const grid = element('spaces');
const filters = element('filters');
const newSpace = hook<HTMLButtonElement>(grid, 'new-space');
const connectionStatus = element('connection-status');
const errorBanner = element('action-error');
const dialog = element<HTMLDialogElement>('card-dialog');
const confirm = hook<HTMLButtonElement>(dialog, 'confirm');
const cancel = hook<HTMLButtonElement>(dialog, 'cancel');
const nameInput = hook<HTMLInputElement>(dialog, 'space-name-input');
const agentOptions = element('agent-options');
const assignError = element('assign-error');
const savedSection = element('saved-spaces');
const savedList = element('saved-list');
const notifyMe = hook<HTMLButtonElement>(document, 'notify-me');

notifyMe.hidden = !noticesAvailable;
/** What opens the side panel, where a click in this page cannot. */
let panelKey: string | undefined;
if (!panelOpensByClick) {
  void chrome.commands.getAll().then((commands) => { panelKey = commands.find(({ name }) => name === 'open-panel')?.shortcut; });
}

const theme = matchMedia('(prefers-color-scheme: dark)');
const setTheme = () => { document.body.dataset.theme = theme.matches ? 'dark' : 'light'; };
theme.addEventListener('change', setTheme);
setTheme();

function trustedClick(button: HTMLElement, handle: () => void) {
  button.addEventListener('click', (event) => {
    if (event.isTrusted) handle();
  });
}

function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

let port: chrome.runtime.Port | undefined;
let connected = false;
let creating = false;
let filter: CardFilter = 'all';
let spaces: OverviewSpace[] = [];
let dialogAction: { spaceId: number; action: 'rename' | 'close' | 'assign' } | undefined;

function reportError(error: string, banner = errorBanner) {
  setText(banner, error);
  banner.hidden = !error;
}

async function sendAction(action: OverviewAction | OverviewRecoveryAction, banner = errorBanner) {
  if (!connected) return false;
  reportError('', banner);
  try {
    const result: OverviewActionResult = await chrome.runtime.sendMessage({ type: 'overview-action', ...action });
    if (result?.ok) return true;
    const error = result?.error ?? 'The Space action could not be completed.';
    reportError(result?.code ? `${result.code}: ${error}` : error, banner);
  } catch {
    reportError('The Space action was interrupted. Try again when Spaces reconnect.', banner);
  }
  return false;
}

async function showAgentOptions(selection: NonNullable<typeof dialogAction>) {
  const status = element('agent-status');
  setText(status, 'Looking for connected agents…');
  agentOptions.replaceChildren();
  agentOptions.inert = false;
  reportError('', assignError);
  try {
    const result: OverviewSavedResult = await chrome.runtime.sendMessage({ type: 'overview-action', action: 'list-saved' });
    if (!dialog.open || dialogAction !== selection) return;
    if (!result?.ok) throw new Error(result?.error);
    setText(status, result.agents.length ? '' : 'No agents are connected.');
    for (const { agentKey, agentName } of result.agents) {
      const option = document.createElement('button');
      option.type = 'button';
      option.dataset.testid = 'agent-option';
      option.dataset.agentKey = agentKey;
      const key = document.createElement('small');
      key.textContent = agentKey;
      option.append(agentName, key);
      trustedClick(option, () => {
        if (agentOptions.inert) return;
        agentOptions.inert = true;
        void sendAction({ action: 'assign', spaceId: selection.spaceId, agentKey }, assignError).then((ok) => {
          if (!dialog.open || dialogAction !== selection) return;
          agentOptions.inert = false;
          if (ok) dialog.close();
          else option.focus();
        });
      });
      agentOptions.append(option);
    }
  } catch {
    if (dialog.open && dialogAction === selection) setText(status, 'Could not load connected agents. Reopen Assign to try again.');
  }
}

function showDialog(space: OverviewSpace, action: 'rename' | 'close' | 'details' | 'assign') {
  if (!connected) return;
  dialogAction = action === 'details' ? undefined : { spaceId: space.spaceId, action };
  element('rename-field').hidden = action !== 'rename';
  element('owner-details').hidden = action !== 'details';
  element('agent-picker').hidden = action !== 'assign';
  confirm.hidden = action === 'details' || action === 'assign';
  confirm.classList.toggle('primary', action === 'rename');
  confirm.classList.toggle('destructive', action === 'close');
  setText(cancel, action === 'details' ? 'Close' : 'Cancel');
  setText(confirm, action === 'rename' ? 'Save name' : 'Stop and close');
  setText(element('dialog-title'), {
    rename: 'Rename Space', close: 'Stop the task and close this Space?', details: space.name, assign: 'Assign Space',
  }[action]);
  nameInput.value = action === 'rename' ? space.name : '';
  setText(element('owner-name'), space.ownerName ?? 'No agent');
  setText(element('owner-key'), space.owner ?? '—');
  dialog.showModal();
  if (action === 'rename') {
    nameInput.focus();
    nameInput.select();
  }
  if (action === 'assign' && dialogAction) void showAgentOptions(dialogAction);
}

async function confirmDialog() {
  if (!dialogAction || !dialog.open || dialogAction.action === 'assign') return;
  const { spaceId, action } = dialogAction;
  const name = nameInput.value.trim();
  if (action === 'rename' && !name) {
    nameInput.focus();
    return;
  }
  dialog.close();
  await sendAction(action === 'rename' ? { action, spaceId, name } : { action, spaceId });
}

trustedClick(confirm, () => { void confirmDialog(); });
trustedClick(cancel, () => dialog.close());
nameInput.addEventListener('keydown', (event) => {
  if (event.isTrusted && event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    void confirmDialog();
  }
});

function activityLabel(seconds: number) {
  if (seconds < 60) return seconds < 5 ? 'Just now' : `${seconds}s ago`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

function createCard(initial: OverviewSpace) {
  const template = element<HTMLTemplateElement>('space-template');
  const card = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const { spaceId } = initial;
  card.dataset.spaceId = String(spaceId);
  let space = initial;
  let previewTab = activeTab(initial);
  let previewRequested = false;
  let model = cardModel(space);

  const name = hook(card, 'space-name');
  const state = hook(card, 'space-state');
  const address = hook(card, 'space-address');
  const line = hook(card, 'space-last-line');
  const agent = hook(card, 'space-agent');
  const activity = hook(card, 'space-activity');
  const image = hook<HTMLImageElement>(card, 'space-preview');
  const open = hook(card, 'space-open');
  const primary = hook<HTMLButtonElement>(card, 'space-primary');
  const pause = hook(card, 'space-pause');
  const handBack = hook<HTMLButtonElement>(card, 'space-hand-back');
  const menu = card.querySelector('details')!;
  const menuButton = hook(card, 'space-menu');
  const menuItems = card.querySelector('.menu-items')!;

  function updateAssign() {
    const assign = menuItems.querySelector<HTMLButtonElement>('[data-testid="space-assign"]');
    // Hiding it, or showing it again, in an open menu would move "Stop and close Space" to where the Person is about to click.
    if (assign) assign.disabled = space.control !== 'USER_CONTROL' && space.control !== 'STOPPED';
  }

  function clearPreview() {
    image.hidden = true;
    image.removeAttribute('src');
    previewRequested = false;
  }

  function update(next: OverviewSpace) {
    const tab = activeTab(next);
    if (tab?.tabId !== previewTab?.tabId || tab?.url !== previewTab?.url) clearPreview();
    space = next;
    previewTab = tab;
    model = cardModel(space);
    card.dataset.state = model.state;
    setText(name, space.name);
    setText(state, model.label);
    setText(line, model.lastLine);
    setText(address, model.address);
    setText(agent, model.agent);
    setText(activity, activityLabel(model.activitySeconds));
    open.setAttribute('aria-label', `Open Space: ${space.name}`);
    menuButton.setAttribute('aria-label', `Space menu: ${space.name}`);
    setText(primary, model.primaryAction);
    updateAssign();
    primary.disabled = model.primary === 'giveBack' && !space.ownerConnected;
    pause.hidden = model.secondary !== 'pause';
    handBack.hidden = model.secondary !== 'giveBack';
    handBack.disabled = !space.ownerConnected;
  }

  image.addEventListener('load', () => { image.hidden = false; });
  image.addEventListener('error', () => { image.hidden = true; });
  trustedClick(open, () => { void sendAction({ action: 'open', spaceId }); });
  open.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) void sendAction({ action: 'open', spaceId });
  });
  trustedClick(primary, () => { void sendAction({ action: model.primary, spaceId }); });
  trustedClick(pause, () => { void sendAction({ action: 'pause', spaceId }); });
  trustedClick(handBack, () => { void sendAction({ action: 'giveBack', spaceId }); });
  menuButton.addEventListener('click', (event) => {
    if (!event.isTrusted) event.preventDefault();
  });
  menu.addEventListener('toggle', () => {
    menuItems.replaceChildren();
    if (!menu.open) return;
    menuItems.append(element<HTMLTemplateElement>('space-menu-template').content.cloneNode(true));
    updateAssign();
    if (!panelOpensByClick) {
      setText(hook(menuItems, 'space-panel'), panelKey ? `Open Space, then press ${panelKey}` : 'Open Space');
    }
    for (const action of ['rename', 'close', 'details', 'panel', 'stop', 'assign'] as const) {
      trustedClick(hook(menuItems, `space-${action}`), () => {
        menu.open = false;
        menuButton.focus();
        if (action === 'panel') void sendAction({ action: panelOpensByClick ? action : 'open', spaceId });
        else if (action === 'stop') void sendAction({ action, spaceId });
        else showDialog(space, action);
      });
    }
  });

  return {
    card, menu, update, clearPreview,
    requestPreview(connection: chrome.runtime.Port, periodic: boolean) {
      if (!previewTab || card.hidden || (previewRequested && !periodic)) return;
      previewRequested = true;
      const request: OverviewRequest = { type: 'preview', spaceId };
      connection.postMessage(request);
    },
    showPreview(message: Extract<OverviewUpdate, { type: 'preview' }>) {
      if (message.tabId === previewTab?.tabId && image.getAttribute('src') !== message.image) image.src = message.image;
    },
    updateActivity(now: number) { setText(activity, activityLabel(cardModel(space, now).activitySeconds)); },
  };
}

const cards = new Map<number, ReturnType<typeof createCard>>();
const savedRows = new Map<number, HTMLElement>();

function createSavedRow(spaceId: number) {
  const row = element<HTMLTemplateElement>('saved-template').content.firstElementChild!.cloneNode(true) as HTMLElement;
  row.dataset.spaceId = String(spaceId);
  const restore = hook<HTMLButtonElement>(row, 'saved-restore');
  const forget = hook<HTMLButtonElement>(row, 'saved-forget');
  for (const [action, button] of [['restore', restore], ['forget', forget]] as const) {
    trustedClick(button, () => {
      restore.disabled = forget.disabled = true;
      void sendAction({ action, spaceId }).finally(() => { restore.disabled = forget.disabled = false; });
    });
  }
  return row;
}

function renderSaved(spaces: SavedSpaceSummary[]) {
  const ids = new Set(spaces.map(({ spaceId }) => spaceId));
  for (const [id, row] of savedRows) {
    if (ids.has(id)) continue;
    row.remove();
    savedRows.delete(id);
  }
  let position = savedList.firstElementChild;
  for (const { spaceId, name, tabCount } of spaces) {
    const row = savedRows.get(spaceId) ?? createSavedRow(spaceId);
    savedRows.set(spaceId, row);
    setText(hook(row, 'saved-name'), name);
    setText(hook(row, 'saved-tab-count'), tabCount === 1 ? '1 tab' : `${tabCount} tabs`);
    if (row !== position) savedList.insertBefore(row, position);
    position = row.nextElementSibling;
  }
  savedSection.hidden = !spaces.length;
}

const filterButtons = {
  all: hook<HTMLButtonElement>(filters, 'filter-all'),
  needsYou: hook<HTMLButtonElement>(filters, 'filter-needs-you'),
  paused: hook<HTMLButtonElement>(filters, 'filter-paused'),
};

async function refreshPreviews(periodic = false) {
  const connection = port;
  if (!connection || !connected || !cards.size) return;
  try {
    // Chromium can mark an active Overview tab hidden when its window is covered.
    if (document.hidden) {
      const tab = await chrome.tabs.getCurrent();
      if (!tab?.active || (await chrome.windows.get(tab.windowId)).state === 'minimized') return;
    }
    if (port !== connection) return;
    for (const card of cards.values()) card.requestPreview(connection, periodic);
  } catch {
    // onDisconnect will reconnect the port.
  }
}

document.addEventListener('visibilitychange', () => { void refreshPreviews(true); });

function render() {
  const counts = filterCounts(spaces);
  for (const kind of Object.keys(filterButtons) as CardFilter[]) {
    const button = filterButtons[kind];
    button.dataset.count = String(counts[kind]);
    setText(button.querySelector('span')!, String(counts[kind]));
    button.setAttribute('aria-pressed', String(filter === kind));
  }
  const ids = new Set(spaces.map(({ spaceId }) => spaceId));
  for (const [id, view] of cards) {
    if (ids.has(id)) continue;
    view.card.remove();
    cards.delete(id);
  }
  let position = grid.firstElementChild;
  for (const space of spaces) {
    const view = cards.get(space.spaceId) ?? createCard(space);
    cards.set(space.spaceId, view);
    view.update(space);
    view.card.hidden = !matchesFilter(space, filter);
    if (view.card.hidden) view.menu.open = false;
    if (view.card !== position) grid.insertBefore(view.card, position);
    position = view.card.nextElementSibling;
  }
  element('empty').hidden = !connected || counts.all !== 0 || savedRows.size !== 0;
  element('no-matches').hidden = !connected || counts.all === 0 || counts[filter] !== 0;
  void refreshPreviews();
}

for (const kind of Object.keys(filterButtons) as CardFilter[]) {
  trustedClick(filterButtons[kind], () => {
    filter = kind;
    render();
  });
}

document.addEventListener('click', (event) => {
  if (!event.isTrusted || !(event.target instanceof Node)) return;
  for (const { menu } of cards.values()) if (menu.open && !menu.contains(event.target)) menu.open = false;
});

async function createSpace() {
  if (!connected || creating) return;
  creating = newSpace.disabled = true;
  try {
    await sendAction({ action: 'create' });
  } finally {
    creating = newSpace.disabled = false;
  }
}

trustedClick(newSpace, () => { void createSpace(); });
document.addEventListener('keydown', (event) => {
  if (!event.isTrusted || event.repeat || event.isComposing || event.key.toLowerCase() !== 'n' ||
      event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || dialog.open || !connected) return;
  if (event.target instanceof HTMLElement && (event.target.matches('input, textarea, select') || event.target.isContentEditable)) return;
  event.preventDefault();
  void createSpace();
});

async function noticePreference(request: HandoffNoticeRequest) {
  const result: HandoffNoticeResult = await chrome.runtime.sendMessage(request);
  if (!result?.ok) throw new Error('The notification setting could not be loaded or saved.');
  return result.enabled;
}

async function refreshNotifySwitch(connection: chrome.runtime.Port) {
  try {
    const enabled = await noticePreference({ type: 'handoff-notice', action: 'get' });
    if (port !== connection) return;
    notifyMe.setAttribute('aria-checked', String(enabled));
    notifyMe.disabled = false;
  } catch {
    if (port === connection) reportError('The notification setting could not be loaded.');
  }
}

trustedClick(notifyMe, () => {
  if (!port || !connected || notifyMe.disabled) return;
  const connection = port;
  const enabled = notifyMe.getAttribute('aria-checked') === 'true';
  notifyMe.disabled = true;
  reportError('');
  void (async () => {
    try {
      if (!enabled && !await chrome.permissions.request({ permissions: ['notifications'] })) return;
      const next = await noticePreference({ type: 'handoff-notice', action: 'set', enabled: !enabled });
      if (port === connection) notifyMe.setAttribute('aria-checked', String(next));
    } catch {
      if (port === connection) reportError('The notification setting could not be saved.');
    } finally {
      if (port === connection) notifyMe.disabled = false;
    }
  })();
});

chrome.permissions.onRemoved.addListener(({ permissions }) => {
  if (port && connected && permissions?.includes('notifications')) void refreshNotifySwitch(port);
});

function setConnected(value: boolean) {
  connected = value;
  filters.inert = grid.inert = !value;
  grid.hidden = !value;
  connectionStatus.hidden = value;
  if (!value) {
    element('empty').hidden = element('no-matches').hidden = true;
    savedSection.hidden = true;
    notifyMe.disabled = true;
    setText(element('broker-status'), 'Broker reconnecting');
    if (dialog.open) dialog.close();
    for (const { clearPreview } of cards.values()) clearPreview();
  }
}

function showStatus({ brokerConnected, browser, version, update }: Extract<OverviewUpdate, { type: 'state' }>) {
  setText(element('broker-status'), brokerConnected ? 'Broker connected' : 'Broker disconnected');
  setText(element('browser-status'), browser.name ?? 'Chromium browser');
  const updateVersion = typeof update?.version === 'string' ? update.version : version;
  const stage = update?.status ?? update?.phase ?? update?.state;
  const reason = typeof update?.reason === 'string' ? ` (${update.reason})` : '';
  const status = typeof stage === 'string' && stage ? `Update ${stage}${reason}` : 'Update status unavailable';
  setText(element('update-status'), `v${updateVersion} · ${status}`);
}

function connect() {
  let connection: chrome.runtime.Port;
  try {
    connection = chrome.runtime.connect({ name: OVERVIEW_PORT });
  } catch {
    setTimeout(connect, reconnectInterval);
    return;
  }
  port = connection;
  connection.onMessage.addListener((message: OverviewUpdate) => {
    if (port !== connection) return;
    if (message.type === 'state') {
      spaces = message.spaces.sort((a, b) => a.createdAt - b.createdAt || a.spaceId - b.spaceId);
      if (!connected && noticesAvailable) void refreshNotifySwitch(connection);
      setConnected(true);
      showStatus(message);
      renderSaved(message.savedSpaces);
      render();
    } else if (message.type === 'preview') {
      cards.get(message.spaceId)?.showPreview(message);
    }
  });
  connection.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port !== connection) return;
    port = undefined;
    setConnected(false);
    setTimeout(connect, reconnectInterval);
  });
}

setInterval(() => {
  const now = Date.now();
  for (const card of cards.values()) card.updateActivity(now);
  void refreshPreviews(true);
}, previewInterval);
connect();
