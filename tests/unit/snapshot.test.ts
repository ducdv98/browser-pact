import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import invoiceNodes from '../fixtures/invoice-ax-tree.json' with { type: 'json' };
import { buildSnapshot, createSnapshotRefs } from '../../mcp/snapshot.ts';

type AXValue = { type: string; value: string | number | boolean };
type AXNode = {
  nodeId: string;
  ignored?: boolean;
  role: AXValue;
  name: AXValue;
  backendDOMNodeId?: number;
  childIds: string[];
  value?: AXValue;
  properties?: { name: string; value: AXValue }[];
};
function node(id: number, role: string, name = '', children: number[] = [], details: Partial<AXNode> = {}): AXNode {
  return {
    nodeId: String(id), backendDOMNodeId: id,
    role: { type: 'role', value: role },
    name: { type: 'computedString', value: name },
    childIds: children.map(String), ...details,
  };
}

const url = 'https://shop.example/checkout';
const tree = {
  url, title: 'Checkout',
  documents: [{
    nodes: [
      node(1, 'RootWebArea', 'Checkout', [2]),
      node(2, 'generic', '', [3, 4, 5, 6, 7, 8, 9, 10]),
      node(3, 'heading', 'Checkout', [], {
        properties: [{ name: 'level', value: { type: 'integer', value: 1 } }],
      }),
      node(4, 'textbox', 'Email', [], {
        value: { type: 'string', value: 'a@b.example' },
        properties: [{ name: 'focused', value: { type: 'booleanOrUndefined', value: true } }],
      }),
      node(5, 'textbox', 'Password', [], { value: { type: 'string', value: '••••••' } }),
      node(6, 'link', 'Help'),
      node(7, 'StaticText', 'Total: $42.00', [11]),
      node(8, 'Iframe'),
      node(9, 'listitem', 'Card A'),
      node(10, 'button', 'Take over'),
      node(11, 'InlineTextBox', 'Total: $42.00'),
    ],
    dom: new Map([
      [5, { attributes: { type: 'password' }, inViewport: true }],
      [6, { attributes: { href: '/checkout#help' }, inViewport: true }],
      [7, { inViewport: false }],
      [9, { attributes: { draggable: 'true' }, inViewport: false }],
      [10, { overlay: true, inViewport: true }],
    ]),
  }, {
    sessionId: 'child-1', ownerBackendNodeId: 8,
    nodes: [
      node(1, 'RootWebArea', 'Confirm', [3]),
      node(3, 'button', 'Confirm', [], {
        properties: [{ name: 'disabled', value: { type: 'booleanOrUndefined', value: true } }],
      }),
    ],
  }],
};

test('formats AX and DOM data, omits overlay and secrets, and stitches child sessions at their owners', () => {
  const refs = createSnapshotRefs();
  assert.equal(buildSnapshot(tree, { scope: 'full_page', refs }), [
    `url: ${url}`,
    'title: Checkout',
    '- heading "Checkout" @1 [level=1]',
    '- textbox "Email" @2 value="a@b.example" [focused]',
    '- textbox "Password" @3',
    '- link "Help" @4 [href=#help]',
    '- text "Total: $42.00"',
    '- iframe @5',
    '  - button "Confirm" @6 [disabled]',
    '- listitem "Card A" @7 [draggable]',
  ].join('\n'));

  const viewport: string = buildSnapshot(tree, { scope: 'viewport', refs });
  assert.match(viewport, /- heading "Checkout" @1/);
  assert.match(viewport, /  - button "Confirm" @6/);
  assert.match(viewport, /(?:below the viewport|outside the viewport)/i);
  assert.doesNotMatch(viewport, /Total:|Card A|••••|Take over/);

  const rooted: string = buildSnapshot(tree, { scope: 'full_page', refs, root: '@5' });
  assert.match(rooted, /- button "Confirm" @6/);
  assert.doesNotMatch(rooted, /- heading|- textbox/);
});

test('truncates AX names, values, static text and line count', () => {
  const nodes = [
    node(1, 'RootWebArea', '', Array.from({ length: 60 }, (_, i) => i + 2)),
    node(2, 'textbox', 'n'.repeat(170), [], { value: { type: 'string', value: 'v'.repeat(130) } }),
    ...Array.from({ length: 59 }, (_, i) => node(i + 3, 'StaticText', String(i).padStart(2, '0') + 's'.repeat(210))),
  ];
  const snapshot: string = buildSnapshot({ url, title: 'Long page', documents: [{ nodes }] }, {
    scope: 'full_page', maxLines: 50, refs: createSnapshotRefs(),
  });
  assert.match(snapshot, /n{160}/);
  assert.match(snapshot, /v{120}/);
  assert.match(snapshot, /00s{198}/);
  assert.doesNotMatch(snapshot, /n{161}|v{121}|s{199}|text "58/);
  assert.match(snapshot, /truncat/i);
  assert.equal(snapshot.split('\n').filter((line) => /^ *- /.test(line)).length <= 50, true);
});

test('formats headings and control state from a recorded Chrome AX tree', () => {
  const snapshot: string = buildSnapshot({
    url: 'https://billing.example/invoice', title: 'Invoice', documents: [{ nodes: invoiceNodes }],
  }, { scope: 'full_page', refs: createSnapshotRefs() });
  assert.match(snapshot, /^url: https:\/\/billing\.example\/invoice\ntitle: Invoice\n/);
  assert.match(snapshot, /- heading "Invoice" @\d+ \[level=1\]/);
  assert.match(snapshot, /- checkbox "Paid" @\d+ \[checked\]/);
  assert.match(snapshot, /- button "Remind" @\d+ \[disabled\]/);
  assert.doesNotMatch(snapshot, /RootWebArea|InlineTextBox|- none/);
});

for (const [container, role, label] of [
  ['rowgroup', 'row', 'rows'], ['list', 'listitem', 'list items'],
  ['listbox', 'option', 'options'], ['tree', 'treeitem', 'tree items'],
]) {
  test(`condenses a long run of ${role}s and keeps active items and stable refs`, () => {
    const itemIds = Array.from({ length: 40 }, (_, index) => index + 10);
    const nodes = [
      node(1, 'RootWebArea', '', [2, 3, 4]),
      node(2, container, '', itemIds),
      node(3, container, 'Short run', itemIds.slice(0, 30).map((id) => id + 100)),
      node(4, 'button', 'After the runs'),
      ...itemIds.map((id, index) => node(id, role, `Item ${index + 1}`, index === 25 ? [5] : index === 26 ? [6] : [], {
        properties: index === 24 ? [{ name: 'selected', value: { type: 'boolean', value: true } }] : [],
      })),
      node(5, 'generic', '', [], {
        properties: [{ name: 'focused', value: { type: 'boolean', value: true } }],
      }),
      node(6, 'checkbox', 'Mark item', [], {
        properties: [{ name: 'checked', value: { type: 'tristate', value: 'mixed' } }],
      }),
      ...itemIds.slice(0, 30).map((id, index) => node(id + 100, role, `Short item ${index + 1}`)),
    ];
    const page = { url, title: 'Items', documents: [{ nodes }] };
    const options = { scope: 'full_page' as const, refs: createSnapshotRefs() };
    const compact = buildSnapshot(page, options);
    const parentRef = new RegExp(`14 ${label} omitted.*root.*(@\\d+)`).exec(compact)?.[1];
    assert.ok(parentRef, compact);
    assert.deepEqual([...compact.matchAll(/"Item (\d+)"/g)].map((match) => Number(match[1])),
      [...Array.from({ length: 20 }, (_, index) => index + 1), 25, 26, 27, 38, 39, 40]);
    assert.equal([...compact.matchAll(/"Short item \d+"/g)].length, 30);

    const expanded = buildSnapshot(page, { ...options, maxLines: 1500 });
    assert.equal([...expanded.matchAll(/"Item \d+"/g)].length, 40);
    assert.doesNotMatch(expanded, /omitted/);
    const rooted = buildSnapshot(page, { ...options, root: parentRef });
    assert.equal([...rooted.matchAll(/"Item \d+"/g)].length, 40);
    assert.doesNotMatch(rooted, /omitted|Short run|After the runs/);
    assert.equal(buildSnapshot(page, options), compact);
    for (const line of compact.matchAll(/^ *- .* @\d+.*$/gm)) {
      assert.ok(expanded.includes(line[0]), `Expected stable ref in ${line[0]}`);
    }
  });
}

test('expands a run inside an unnamed container without combining it with other siblings', () => {
  const optionIds = Array.from({ length: 32 }, (_, index) => index + 10);
  const nodes = [
    node(1, 'RootWebArea', '', [2, 3]),
    node(2, 'generic', '', optionIds),
    node(3, 'option', 'Outside the container'),
    ...optionIds.map((id, index) => node(id, 'option', `Option ${index + 1}`)),
  ];
  const page = { url, title: 'Options', documents: [{ nodes }] };
  const options = { scope: 'full_page' as const, refs: createSnapshotRefs() };
  const compact = buildSnapshot(page, options);
  const root = /9 options omitted.*root="(@\d+)"/.exec(compact)?.[1];
  assert.ok(root);
  assert.match(compact, /Outside the container/);
  const expanded = buildSnapshot(page, { ...options, root });
  assert.equal([...expanded.matchAll(/"Option \d+"/g)].length, 32);
  assert.doesNotMatch(expanded, /omitted|Outside the container/);
});

test('following a full-page omission hint expands beyond 1500 lines by default', () => {
  const rowIds = Array.from({ length: 1251 }, (_, index) => 10 + index * 3);
  const nodes = [
    node(1, 'RootWebArea', '', [2]),
    node(2, 'table', 'Orders', rowIds),
    ...rowIds.flatMap((id, index) => [
      node(id, 'row', '', [id + 1, id + 2]),
      node(id + 1, 'rowheader', `Order ${index + 1}`),
      node(id + 2, 'cell', 'Ready'),
    ]),
  ];
  const page = { url, title: 'Orders', documents: [{ nodes }] };
  const refs = createSnapshotRefs();
  const compact = buildSnapshot(page, { scope: 'full_page', refs });
  const hint = /1228 rows omitted.*root="(@\d+)"[^\n]*scope[^\n]*"full_page"/.exec(compact);
  assert.ok(hint, 'Expected the omission hint to supply both root and scope');

  const expanded = buildSnapshot(page, { scope: 'full_page', refs, root: hint[1] });
  assert.match(expanded, /rowheader "Order 1251"/);
  assert.doesNotMatch(expanded, /truncated/);
  const limited = buildSnapshot(page, { scope: 'full_page', refs, root: hint[1], maxLines: 50 });
  assert.match(limited, /output truncated at 50 lines/);

  const viewport = buildSnapshot(page, { scope: 'viewport', refs });
  const viewportHint = /1228 rows omitted[^\n]*/.exec(viewport);
  assert.ok(viewportHint);
  assert.doesNotMatch(viewportHint[0], /full_page/);
});

test('shortens long hrefs and removes only names repeated by printed content', () => {
  const href = '/' + 'x'.repeat(90);
  const nodes = [
    node(1, 'RootWebArea', '', [2, 3, 4, 5, 6, 13]),
    node(2, 'row', 'Order 1 Ready', [7, 8]),
    node(3, 'row', 'Urgent order', [9]),
    node(4, 'link', 'Long link', [10]),
    node(5, 'link', 'Boundary link'),
    node(6, 'button', 'Save', [11, 12]),
    node(7, 'rowheader', 'Order 1'),
    node(8, 'cell', 'Ready'),
    node(9, 'gridcell', 'Order 2'),
    node(10, 'StaticText', 'Long link'),
    node(11, 'StaticText', 'Save'),
    node(12, 'StaticText', 'Save changes now'),
    node(13, 'link', 'Another long link'),
  ];
  const dom = new Map([
    [4, { attributes: { href }, inViewport: false }],
    [5, { attributes: { href: href.slice(0, 80) } }],
    [10, { inViewport: false }],
    [13, { attributes: { href }, inViewport: false }],
  ]);
  const page = { url, title: 'Orders', documents: [{ nodes, dom }] };
  const options = { scope: 'full_page' as const, refs: createSnapshotRefs() };
  const compact = buildSnapshot(page, options);
  assert.match(compact, /- row @\d+\n  - rowheader "Order 1" @\d+\n  - cell "Ready" @\d+/);
  assert.match(compact, /- row "Urgent order"/);
  assert.match(compact, /- link "Long link" @\d+ \[href=\/x{79}…\]/);
  assert.match(compact, /- link "Boundary link" @\d+ \[href=\/x{79}\]/);
  assert.doesNotMatch(compact, /text "(Long link|Save)"/);
  assert.match(compact, /text "Save changes now"/);
  assert.equal(compact.match(/hrefs were shortened/g)?.length, 1);
  assert.match(compact.split('\n').at(-1) ?? '', /hrefs were shortened.*root.*maxLines/);

  const viewport = buildSnapshot(page, { ...options, scope: 'viewport' });
  assert.match(viewport, /Boundary link/);
  assert.doesNotMatch(viewport, /hrefs were shortened/);

  const expanded = buildSnapshot(page, { ...options, maxLines: 100 });
  assert.match(expanded, /- row "Order 1 Ready"/);
  assert.ok(expanded.includes(`[href=${href}]`));
  assert.doesNotMatch(expanded, /hrefs were shortened/);
  const linkRef = /- link "Long link" (@\d+)/.exec(compact)?.[1];
  assert.ok(linkRef);
  const rooted = buildSnapshot(page, { ...options, root: linkRef });
  assert.ok(rooted.includes(`[href=${href}]`));
});

test('prints a row name when the line limit cuts off the cells that repeat it', () => {
  const textIds = Array.from({ length: 1499 }, (_, index) => index + 10);
  const nodes = [
    node(1, 'RootWebArea', '', [...textIds, 2]),
    node(2, 'row', 'Order 1 Ready', [3, 4]),
    node(3, 'rowheader', 'Order 1'),
    node(4, 'cell', 'Ready'),
    ...textIds.map((id) => node(id, 'StaticText', 'Entry')),
  ];
  const snapshot = buildSnapshot({ url, title: 'Orders', documents: [{ nodes }] }, {
    scope: 'full_page', refs: createSnapshotRefs(),
  });
  assert.match(snapshot.split('\n').at(-2) ?? '', /^- row "Order 1 Ready" @\d+$/);
  assert.match(snapshot, /output truncated at 1500 lines/);
});

test('repeated-text removal stays within a frame when iframe owners are ignored', () => {
  const page = { url, title: 'Frames', documents: [{
    nodes: [
      node(1, 'RootWebArea', '', [2, 5]),
      node(2, 'button', 'Confirm', [3, 4]),
      node(3, 'StaticText', 'Confirm'),
      node(4, 'Iframe', '', [], { ignored: true }),
      node(5, 'row', 'Ready', [6]),
      node(6, 'Iframe', '', [], { ignored: true }),
    ],
  }, {
    ownerBackendNodeId: 4,
    nodes: [
      node(7, 'RootWebArea', '', [8, 9]),
      node(8, 'StaticText', 'Confirm'),
      node(9, 'button', 'Close', [10]),
      node(10, 'StaticText', 'Close'),
    ],
  }, {
    ownerBackendNodeId: 6,
    nodes: [node(11, 'RootWebArea', '', [12]), node(12, 'cell', 'Ready')],
  }] };
  const compact = buildSnapshot(page, { scope: 'full_page', refs: createSnapshotRefs() });
  assert.equal(compact, [
    `url: ${url}`,
    'title: Frames',
    '- button "Confirm" @1',
    '  - text "Confirm"',
    '  - button "Close" @2',
    '- row "Ready" @3',
    '  - cell "Ready" @4',
  ].join('\n'));
});

test('cuts large link URLs and names with a bounded heap', () => {
  const moduleUrl = new URL('../../mcp/snapshot.ts', import.meta.url);
  const result = spawnSync(process.execPath, ['--max-old-space-size=48', '--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { buildSnapshot, createSnapshotRefs } from ${JSON.stringify(moduleUrl.href)};
    const url = 'https://shop.example/checkout';
    const nodes = [{
      nodeId: '1', backendDOMNodeId: 1, role: { value: 'link' },
      name: { value: '  ' + '🛒 \\n'.repeat(2_000_000) },
    }];
    const dom = new Map([[1, { attributes: { href: '/' + 'x'.repeat(6_000_000) } }]]);
    const snapshot = buildSnapshot({ url, title: 'Large link', documents: [{ nodes, dom }] }, {
      scope: 'full_page', refs: createSnapshotRefs(),
    });
    assert.ok(snapshot.includes('"' + '🛒 '.repeat(80) + '…" @1 [href=/' + 'x'.repeat(79) + '…]'));
  `], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
