import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { until } from '../unit/firefox-fixture.ts';
import { FIREFOX_EXTENSION_ID } from '../../shared/identity.ts';
import { setup } from './setup.ts';

const xprop = (...args: string[]) => execFileSync('xprop', args, { encoding: 'utf8' });

/** The titles of the desktop's windows, which show each one's selected tab. */
function windowTitles() {
  const ids = xprop('-root', '_NET_CLIENT_LIST').match(/0x[0-9a-f]+/g) ?? [];
  return ids.map((id) => xprop('-id', id, '_NET_WM_NAME')).join('');
}

// The window manager decides whether the window with the Overview also comes to the front.
async function overviewOpens(t: { signal: AbortSignal }) {
  await until(async () => windowTitles().includes('Spaces · browser-pact') || undefined, 'the Overview to open', t.signal);
}

test('The Overview shortcut opens the Overview from a Space that the Agent drives', { timeout: 90_000 }, async (t) => {
  const s = await setup(t);
  await s.person.press('Alt_L', 'Shift_L', 'o');
  await overviewOpens(t);
});

test('The toolbar button opens the Overview from a Space that the Agent drives', { timeout: 90_000 }, async (t) => {
  // The button comes first in the toolbar, where its place is known.
  const button = FIREFOX_EXTENSION_ID.toLowerCase().replace(/[^a-z0-9_-]/g, '_') + '-browser-action';
  const state = JSON.stringify({ placements: { 'nav-bar': [button, 'back-button', 'urlbar-container'] }, currentVersion: 20 });
  const s = await setup(t, { prefs: [
    `user_pref("browser.uiCustomization.state", ${JSON.stringify(state)});`,
    // The sidebar would add its button before this one, and narrow the page.
    'user_pref("sidebar.revamp", false);',
  ] });
  const view = s.site.view();
  await s.person.click({ x: view.x + 22, y: view.y - 20 });
  await overviewOpens(t);
});
