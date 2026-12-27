import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDragPaths } from '../../shared/drag-paths.ts';
import { expectToolError, toolResult, waitFor } from './g1-tools.ts';
import { brokerError, brokerResult, center, keyStep, openBrokerPage, openPage, snapshotRef, textBlock } from './g2-tools.ts';
import { focusWindow } from './g3-tools.ts';
import { withHarness } from './harness.ts';

test('stitches nested frames and resolves stable refs, loose and exact text, CSS, XPath, and open shadow roots', async () => {
  await withHarness({}, async (harness) => {
    const nested = `${harness.urls.extra2}/frame.html?name=remote-inner`;
    const cross = `${harness.urls.localhost}/frame.html?${new URLSearchParams({ name: 'cross', nestedUrl: nested })}`;
    const url = `${harness.urls.main}/ambiguous.html?${new URLSearchParams({ cross })}`;
    const { page, call, action, reply } = await openPage(harness, 'Nested frame selectors', url);
    const snapshot = textBlock(await reply('snapshot', { scope: 'full_page' }));
    const crossRef = snapshotRef(snapshot, 'button', 'cross frame choice');
    const innerRef = snapshotRef(snapshot, 'button', 'inner frame choice');
    assert.match(snapshot, /- iframe @\d+\n +(?:- heading "cross frame heading"|- button "cross frame choice")/);
    assert.match(snapshot, /remote-inner frame heading/);
    assert.doesNotMatch(snapshot, /private password|Take over/);

    const second = textBlock(await reply('snapshot', { scope: 'full_page' }));
    assert.equal(snapshotRef(second, 'button', 'cross frame choice'), crossRef);
    assert.equal(snapshotRef(second, 'button', 'inner frame choice'), innerRef);
    const crossTree = textBlock(await reply('snapshot', { root: '#cross' }));
    assert.match(crossTree, /remote-inner frame heading/);
    assert.doesNotMatch(crossTree, /- heading "Match lab"/);

    const { frames } = await action<{ frames: {
      frameId: string; parentFrameId?: string; sessionId?: string; name: string; owner: string; ownerElement: string;
    }[] }>('frames');
    const remote = frames.find((frame) => frame.name === 'cross');
    const nestedRemote = frames.find((frame) => frame.name === 'remote-inner');
    assert.ok(remote?.sessionId);
    assert.ok(nestedRemote?.sessionId);
    assert.equal(nestedRemote.parentFrameId, remote.frameId);
    assert.match(remote.owner, /^@\d+$/);
    assert.match(remote.ownerElement, /iframe.*cross/);
    assert.match(textBlock(await reply('snapshot', { root: remote.owner })), /cross frame choice/);

    for (const target of ['text=file', 'text="File"', 'text=see ALL orders', 'xpath=//button[@id="file-menu"]', 'css=#shadow-choice']) {
      await action('click', { target });
    }
    assert.deepEqual(await page.evaluate('activated'), ['file', 'file', 'spacing', 'file-menu', 'shadow-choice']);
    expectToolError(await call('click', { target: 'text="file"' }), 'ELEMENT_NOT_FOUND');

    await action('click', { target: '.shared:is([hidden], #same-choice)' });
    assert.equal(await page.evaluate('document.querySelector("#shadow").shadowRoot.querySelector("iframe").contentDocument.querySelector("output").value'),
      'same activated');
    await action('click', { target: innerRef });
    assert.equal(await page.evaluate(`document.querySelector("#shadow").shadowRoot.querySelector("iframe")
      .contentDocument.querySelector("iframe").contentDocument.querySelector("output").value`), 'inner activated');
    await action('click', { target: crossRef });
    assert.equal(await call('evaluate', { frameId: remote.frameId, expression: 'document.querySelector("output").value' }), 'cross activated');
    await action('type', { target: '#remote-inner-editor', text: 'Nested text', slowly: true });
    assert.equal(await call('evaluate', { frameId: nestedRemote.frameId, expression: 'document.querySelector("input").value' }), 'Nested text');
  });
});

test('reports ambiguity across frames and never names field or password values', async () => {
  await withHarness({}, async (harness) => {
    const { call } = await openPage(harness, 'Ambiguous selectors', `${harness.urls.main}/ambiguous.html`);
    const error = expectToolError(await call('click', { target: '.match' }), 'ELEMENT_AMBIGUOUS');
    assert.match(error, /\.match matched 8 elements; make it unique/);
    assert.match(error, /Top match/);
    assert.doesNotMatch(error, /private first value|private password|Secret phrase|Overflow candidate|Frame match/);

    for (const target of ['button:visible', 'button >> nth=0', '//button']) {
      const unsupported = expectToolError(await call('click', { target }), 'BAD_REQUEST');
      assert.match(unsupported, /text=|css=|xpath=|browser_snapshot/);
    }
  });
});

test('ambiguity names withhold text from editable descendants', async () => {
  await withHarness({}, async (harness) => {
    const { page, call } = await openPage(harness, 'Editable ambiguity', `${harness.urls.main}/ambiguous.html`);
    await page.evaluate(`{
      for (const [id, markup] of [
        ['plain', '<span contenteditable="PlAiNtExT-OnLy">Plaintext secret</span>'],
        ['rich', '<span contenteditable="TrUe">Rich text secret</span>'],
        ['empty', '<span contenteditable>Empty attribute secret</span>'],
        ['shadow', '<span slot="label">Slotted secret</span>'],
        ['readable', '<span contenteditable="false">Readable choice</span>'],
      ]) {
        const choice = document.createElement('div');
        choice.id = id;
        choice.className = 'editable-choice';
        choice.setAttribute('role', 'button');
        choice.innerHTML = markup;
        if (id === 'shadow') {
          choice.attachShadow({ mode: 'open' }).innerHTML = '<div contenteditable="plaintext-only"><slot name="label"></slot></div>';
        }
        document.body.prepend(choice);
      }
    }`);
    const error = expectToolError(await call('click', { target: '.editable-choice' }), 'ELEMENT_AMBIGUOUS');
    assert.match(error, /\.editable-choice matched 5 elements/);
    assert.match(error, /Readable choice/);
    assert.doesNotMatch(error, /Plaintext secret|Rich text secret|Empty attribute secret|Slotted secret/);
  });
});

test('a click describes its target and blocker without naming editable text', async () => {
  await withHarness({}, async (harness) => {
    const { page, call, action } = await openPage(harness, 'Editable descriptions', `${harness.urls.main}/waits.html`);
    await page.evaluate(`{
      const box = 'position:fixed; left:240px; top:180px; width:150px; height:60px';
      const target = document.createElement('div');
      target.id = 'editable-target';
      target.style.cssText = box;
      target.innerHTML = '<span contenteditable="PlAiNtExT-OnLy">Target secret</span>';
      const cover = document.createElement('div');
      cover.id = 'editable-cover';
      cover.style.cssText = box;
      cover.setAttribute('contenteditable', 'plaintext-only');
      cover.textContent = 'Blocker secret';
      document.body.append(target, cover);
    }`);
    const blocked = expectToolError(await call('click', { target: '#editable-target' }), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(blocked, /covered by div#editable-cover/);
    await page.evaluate('document.querySelector("#editable-cover").remove()');
    const { clicked } = await action<{ clicked: string }>('click', { target: '#editable-target' });
    assert.match(clicked, /^div#editable-target/);
    assert.doesNotMatch(`${blocked}\n${clicked}`, /Target secret|Blocker secret/);
  });
});

test('searches only the first 50 same-origin iframes and still searches cross-site frames', async (t) => {
  await withHarness({}, async (harness) => {
    const { page, call, action } = await openPage(harness, 'Frame search limit', `${harness.urls.main}/waits.html`);
    const cross = `${harness.urls.localhost}/frame.html?name=across-limit`;
    await page.evaluate(`(async () => {
      const add = (parent, attributes) => new Promise((resolve) => {
        const frame = document.createElement('iframe');
        frame.style.cssText = 'display:block; width:220px; height:70px';
        frame.onload = () => resolve(frame.contentDocument);
        Object.assign(frame, attributes);
        parent.append(frame);
      });
      const main = document.querySelector('main');
      const frames = await Promise.all(Array.from({ length: 49 }, () => add(main, { srcdoc: '<p>Filler</p>' })));
      const host = frames.at(-1).body.appendChild(document.createElement('div'));
      const shadow = host.attachShadow({ mode: 'open' });
      const last = await add(shadow, { srcdoc: '<button id="last-frame">Last searched frame</button>' });
      const beyond = await add(main, { srcdoc: '<button id="beyond-limit">Beyond the frame limit</button>' });
      await add(main, { src: ${JSON.stringify(cross)} });
    })()`);

    await t.test('target resolution reaches frame 50 and the cross-site frame', async () => {
      await action('click', { target: '#last-frame' });
      await action('click', { target: '#across-limit-choice' });
      expectToolError(await call('click', { target: '#beyond-limit' }), 'ELEMENT_NOT_FOUND');
    });
    await t.test('waits still look beyond the frame limit', async () => {
      await action('wait', { selector: '#beyond-limit', text: 'Beyond the frame limit' });
      const gone = await call('wait', { textGone: 'Beyond the frame limit', timeoutMs: 500 });
      assert.match(expectToolError(gone, 'TIMEOUT'), /still false/);
    });
  });
});

test('does pointer and HTML5 drags in the top and child documents, refuses a cross-site drop, then restores Person drags', async () => {
  await withHarness({}, async (harness) => {
    const cross = `${harness.urls.localhost}/drag.html?name=cross`;
    const { page, call, action, spaceId, windowId } = await openPage(harness, 'Frame drags',
      `${harness.urls.main}/drag.html?${new URLSearchParams({ child: '1', cross })}`);
    const receipt = await action<{ kind: string }>('drag', { from: '#pointer', to: '#drop' });
    assert.equal(receipt.kind, 'pointer');
    assert.deepEqual(await page.evaluate('drags'), ['pointer']);
    assert.equal((await action<{ kind: string }>('drag', { from: '#native', to: '#drop' })).kind, 'html5');
    assert.deepEqual(await page.evaluate('drags'), ['pointer', 'Native card']);

    for (const [from, kind] of [['#same-pointer', 'pointer'], ['#same-native', 'html5']]) {
      assert.equal((await action<{ kind: string }>('drag', { from, to: '#same-drop' })).kind, kind);
    }
    const inside = () => page.evaluate('document.querySelector("#same-drag").contentWindow.drags');
    assert.deepEqual(await inside(), ['pointer', 'Native card']);
    expectToolError(await call('drag', { from: '#native', to: '#cross-drop' }), 'ELEMENT_NOT_ACTIONABLE');

    const { frames } = await action<{ frames: { name: string; url: string; frameId: string }[] }>('frames');
    const child = frames.find((frame) => frame.url === cross);
    assert.ok(child);
    assert.deepEqual(await call('evaluate', { frameId: child.frameId, expression: 'drags' }), []);

    toolResult(await harness.callTool(0, 'space_handoff', { spaceId, reason: 'Drag a card' }));
    // On Linux the focus went back to the Person's own window after each drag, so they go to the Space first.
    await focusWindow(harness, windowId);
    await page.drag(await center(page, '#native'), await center(page, '#drop'), 'html5');
    await waitFor(() => page.evaluate('drags'), (value) => Array.isArray(value) && value.length === 3, 'The Person should be able to drag');
    assert.deepEqual(await page.evaluate('drags'), ['pointer', 'Native card', 'Native card']);
  });
});

test('clicks land where they are aimed in scaled, rotated and skewed iframes', async () => {
  await withHarness({}, async (harness) => {
    const cross = `${harness.urls.localhost}/frame.html?${new URLSearchParams({ name: 'cross', nested: '1' })}`;
    const { page, call, action } = await openPage(harness, 'Transformed frames', `${harness.urls.main}/waits.html`);
    await page.evaluate(`{
      document.querySelector('#controls').hidden = true;
      const holder = document.createElement('div');
      holder.id = 'holder';
      holder.style.cssText = 'position: absolute; left: 260px; top: 160px';
      document.body.append(holder);
      for (const [name, src] of [['same', '/frame.html?name=same'], ['cross', ${JSON.stringify(cross)}]]) {
        const frame = document.createElement('iframe');
        Object.assign(frame, { id: name, src });
        frame.style.cssText = 'width: 420px; height: 260px; border: 5px solid red; padding: 7px';
        holder.append(frame);
      }
    }`);
    const { frames } = await waitFor(() => action<{ frames: { name: string; url: string; frameId: string }[] }>('frames'),
      ({ frames }) => frames.length === 4 && ['same', 'cross', 'inner'].every((name) => frames.some(({ url }) => url.includes(`name=${name}`))),
      'The frames should load');
    const frameId = (part: string) => frames.find(({ url }) => url.includes(part))!.frameId;
    for (const [name, other, styles] of [
      ['same', 'cross', ['transform: scale(.6)', 'transform: rotate(25deg)', 'transform: skewX(20deg) rotate(-15deg)', 'rotate: 90deg; scale: .7 .9', 'zoom: .8']],
      ['cross', 'same', ['transform: scale(.6)', 'transform: rotate(25deg)', 'transform: skewX(20deg) rotate(-15deg)', 'rotate: 90deg; scale: .7 .9', 'zoom: .8']],
    ] as const) {
      await page.evaluate(`{
        document.querySelector('#${other}').style.display = 'none';
        document.querySelector('#${name}').style.display = 'block';
      }`);
      for (const style of styles) {
        // The transform of an ancestor moves the frame as its own does.
        for (const on of ['holder', name]) {
          await page.evaluate(`{
            for (const id of ['holder', '${name}']) {
              const element = document.querySelector('#' + id);
              for (const property of ['transform', 'rotate', 'scale', 'zoom']) element.style.removeProperty(property);
            }
            document.querySelector('#${on}').style.cssText += ';${style}';
          }`);
          const inFrame = (expression: string) => call('evaluate', { frameId: frameId(`name=${name}`), expression });
          await inFrame(`{
            document.querySelector('output').value = '';
            window.miss = undefined;
            document.querySelector('#${name}-choice').addEventListener('click', ({ clientX, clientY, currentTarget }) => {
              const box = currentTarget.getBoundingClientRect();
              miss = Math.hypot(clientX - box.x - box.width / 2, clientY - box.y - box.height / 2);
            }, { once: true });
          }`);
          await action('click', { target: `#${name}-choice` });
          assert.equal(await inFrame('document.querySelector("output").value'), `${name} activated`, `${style} on ${on}, ${name} frame`);
          const miss = await inFrame('miss') as number;
          assert.ok(miss < 1.5, `${style} on ${on}, ${name} frame: ${miss} px from the centre`);
        }
      }
    }
    // A frame in a transformed cross-site frame.
    await page.evaluate("document.querySelector('#cross').style.cssText += ';zoom: 1; transform: rotate(12deg) scale(.9)'");
    await action('click', { target: '#inner-choice' });
    assert.equal(await call('evaluate', { frameId: frameId('name=inner'), expression: 'document.querySelector("output").value' }), 'inner activated');
  });
});

test('raw touches and held buttons stay with the frame they started in, one command at a time', async () => {
  await withHarness({}, async (harness) => {
    const frame = `${harness.urls.localhost}/frame.html?name=touch-child`;
    const { page, action, call } = await openPage(harness, 'Ongoing touch',
      `${harness.urls.main}/waits.html?${new URLSearchParams({ frame })}`);
    const child = await harness.person.connectFrame(frame);
    const record = `{
      window.seen = [];
      for (const type of ['touchstart', 'touchmove', 'touchend', 'pointerdown', 'mousedown', 'mouseup']) {
        addEventListener(type, (event) => { if (event.isTrusted) seen.push(type); }, { capture: true, passive: true });
      }
    }`;
    await child.evaluate(record);
    // A page that pans takes the touch away from its listeners.
    await child.evaluate(`new Promise((resolve) => {
      document.documentElement.style.touchAction = 'none';
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    })`);
    await page.evaluate(record);
    const inside = await center(page, 'iframe');
    const outside = { x: inside.x, y: inside.y - 130 };
    const touch = (type: string, ...touchPoints: { x: number; y: number }[]) =>
      action('cdp', { method: 'Input.dispatchTouchEvent', params: { type, touchPoints } });
    await touch('touchStart', inside);
    await touch('touchMove', { x: inside.x, y: inside.y - 40 });
    await touch('touchMove', outside);
    await touch('touchEnd');
    assert.deepEqual(await child.evaluate("seen.filter((type) => type.startsWith('touch'))"),
      ['touchstart', 'touchmove', 'touchmove', 'touchend']);
    assert.deepEqual(await page.evaluate('seen'), []);
    const frameAt = await page.evaluate<{ x: number; y: number }>("(({ x, y }) => ({ x, y }))(document.querySelector('iframe').getBoundingClientRect())");
    const button = await center(child, 'button');
    // A touch that does not move is a tap, which clicks.
    await touch('touchStart', { x: frameAt.x + button.x, y: frameAt.y + button.y });
    await touch('touchEnd');
    await waitFor(() => child.evaluate("document.querySelector('output').value"), (value) => value === 'touch-child activated', 'The tap should click');
    await child.evaluate("document.querySelector('output').value = ''");
    await action('cdp', { method: 'Input.synthesizeTapGesture', params: { x: frameAt.x + button.x, y: frameAt.y + button.y, gestureSourceType: 'mouse' } });
    await waitFor(() => child.evaluate("document.querySelector('output').value"), (value) => value === 'touch-child activated', 'A tap with the mouse should click');

    // Chrome itself chooses which of the two documents gets the release. It must arrive there, once.
    const mouse = (type: string, at: { x: number; y: number }, buttons: number) =>
      action('cdp', { method: 'Input.dispatchMouseEvent', params: { type, ...at, button: 'left', buttons, clickCount: 1 } });
    const events = "seen.splice(0).filter((type) => type.startsWith('mouse'))";
    await child.evaluate("void (document.querySelector('input').value = 'some text to select')");
    for (const selector of ['button', 'input']) {
      await page.evaluate(events);
      await child.evaluate(events);
      const at = await center(child, selector);
      const from = { x: frameAt.x + at.x, y: frameAt.y + at.y };
      await mouse('mousePressed', from, 1);
      await mouse('mouseMoved', { x: from.x - 5, y: from.y }, 1);
      await mouse('mouseMoved', outside, 1);
      // The press and the release are apart, so there is no click, whichever document reports.
      expectToolError(await call('cdp', { method: 'Input.dispatchMouseEvent', params: { type: 'mouseReleased', ...outside, button: 'left', buttons: 0, clickCount: 1 } }), 'INPUT_INTERRUPTED');
      const inChild = await child.evaluate<string[]>(events);
      const seen = [...inChild, ...await page.evaluate<string[]>(events)];
      assert.deepEqual(seen, ['mousedown', 'mouseup'], selector);
      // Only a release in the other document shows that the first one is still asked about the press.
      if (selector === 'button') assert.deepEqual(inChild, ['mousedown'], 'The page around the frame should get this release');
    }
  });
});

test('the extension refuses a drag into or out of a cross-site iframe that reaches it', async () => {
  await withHarness({}, async (harness) => {
    const cross = `${harness.urls.localhost}/drag.html?name=cross`;
    const { page, batch } = await openBrokerPage(harness, 'Refused drags',
      `${harness.urls.main}/drag.html?${new URLSearchParams({ child: '1', cross })}`);
    const child = await harness.person.connectFrame(cross);
    await page.evaluate("window.ended = 0, addEventListener('dragend', () => { ended++; }, true)");
    const inCross = async (selector: string, reveal = true) => {
      if (reveal) await child.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
      const at = await center(child, selector);
      const frame = await page.evaluate<{ x: number; y: number }>(`(() => {
        const frame = document.querySelector('#cross-drag');
        const box = frame.getBoundingClientRect();
        return { x: box.x + frame.clientLeft, y: box.y + frame.clientTop };
      })()`);
      return { x: at.x + frame.x, y: at.y + frame.y };
    };
    const drag = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const { pointer, native } = buildDragPaths(from, to);
      return batch([...pointer, ...native]);
    };
    // Bringing the drop target into view can scroll the page, so the source is measured after it.
    const drop = await inCross('#cross-drop');
    const into = brokerError(await drag(await center(page, '#native'), drop), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(into.message, /cross-site iframe/);
    assert.equal(await page.evaluate('ended'), 1, 'The page should hear that the drag ended');
    const out = brokerError(await drag(await inCross('#cross-native'), await center(page, '#drop')), 'ELEMENT_NOT_ACTIONABLE');
    assert.match(out.message, /cross-site iframe/);
    assert.deepEqual([await page.evaluate('drags'), await child.evaluate('drags')], [[], []]);
    // The page is scrolled: the check uses the point on the screen.
    await page.evaluate("document.body.style.minHeight = '3000px', scrollTo(0, 60)");
    brokerResult(await drag(await center(page, '#native'), await center(page, '#drop')));
    await inCross('#cross-drop');
    await page.evaluate('scrollTo(0, 60)');
    const scrolledDrop = await inCross('#cross-drop', false);
    brokerError(await drag(await center(page, '#native'), scrolledDrop), 'ELEMENT_NOT_ACTIONABLE');
    assert.deepEqual(await page.evaluate('drags'), ['Native card']);
  });
});

test('keys do not go to a new document in the frame that had the focus', async () => {
  await withHarness({}, async (harness) => {
    const { page, batch } = await openBrokerPage(harness, 'Frame navigates', `${harness.urls.main}/drag.html?child=1`);
    await page.evaluate(`new Promise((resolve) => {
      const frame = document.querySelector('#same-drag');
      frame.onload = () => {
        if (!frame.contentDocument.querySelector('#editor')) return;
        frame.contentWindow.focus();
        frame.contentDocument.querySelector('#editor').focus();
        frame.onload = () => frame.contentDocument.querySelector('input').focus();
        resolve();
      };
      frame.src = '/input.html?navigate=1';
    })`);
    const error = brokerError(await batch([
      keyStep('keyDown', 'a'), keyStep('keyUp', 'a'), keyStep('keyDown', 'b', 700), keyStep('keyUp', 'b'),
    ]), 'INPUT_INTERRUPTED');
    assert.equal(error.data?.dispatched, 2);
    const inside = 'document.querySelector("#same-drag").contentWindow';
    assert.deepEqual(await page.evaluate(`[${inside}.location.pathname, ${inside}.document.querySelector("#fresh").value]`),
      ['/input-next.html', '']);
  });
});
