const out = document.querySelector('#out');
const say = (text) => { out.textContent += text + '\n'; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browser = navigator.userAgent.match(/Edg\/[\d.]+/)?.[0] ?? navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0];
say(browser);

document.querySelector('#host').onclick = () => {
  const port = chrome.runtime.connectNative('dev.browser_pact.probe');
  const big = 'a\r\n\u001a\u0000é'.repeat(100_000);
  let began = performance.now();
  port.onDisconnect.addListener(() => say(`host disconnected: ${chrome.runtime.lastError?.message ?? 'no error'}`));
  port.onMessage.addListener((message) => {
    if (message.big !== undefined) {
      say(`echo of a large message with control characters: ${message.big === big ? 'intact' : 'CHANGED'}, ${(performance.now() - began).toFixed(1)} ms`);
      port.postMessage({ parents: true });
    } else {
      say(`started by: ${message.parents}`);
      say(`host arguments: ${JSON.stringify(message.args)}`);
      port.disconnect();
    }
  });
  port.postMessage({ big });
};

async function openWindow(label) {
  say(`${label}: opening in 5 s`);
  await sleep(5000);
  const before = await chrome.windows.getLastFocused();
  const events = [];
  const record = (id) => events.push(id);
  chrome.windows.onFocusChanged.addListener(record);
  const created = await chrome.windows.create({ url: 'data:text/html,<h1>probe window</h1>', focused: false, type: 'normal', width: 900, height: 700 });
  await sleep(3000);
  const after = await chrome.windows.get(created.id);
  say(`${label}: a Chrome window had focus before: ${before.focused}; new window focused: ${after.focused}; focus events: ${JSON.stringify(events)} (new window ${created.id}, -1 means no Chrome window)`);
  say(`${label}: click this page (or leave it covering the new window); screenshot in 5 s`);
  await sleep(5000);
  const target = { tabId: created.tabs[0].id };
  try {
    await chrome.debugger.attach(target, '1.3');
    const began = performance.now();
    const shot = await Promise.race([chrome.debugger.sendCommand(target, 'Page.captureScreenshot'), sleep(10_000)]);
    say(`${label}: screenshot of the covered window: ${shot ? `ok in ${(performance.now() - began).toFixed(0)} ms` : 'NO PICTURE in 10 s'}`);
    await chrome.debugger.detach(target);
  } catch (error) {
    say(`${label}: screenshot failed: ${error.message}`);
  }
  chrome.windows.onFocusChanged.removeListener(record);
  await chrome.windows.remove(created.id);
}
document.querySelector('#focus').onclick = () => openWindow('from another program');
document.querySelector('#here').onclick = () => openWindow('from Chrome');
