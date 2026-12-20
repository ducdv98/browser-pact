import assert from 'node:assert/strict';
import { test } from 'node:test';
import invoiceNodes from '../fixtures/invoice-ax-tree.json' with { type: 'json' };
// @ts-ignore The snapshot builder is added by a later ticket.
import { buildSnapshot, createSnapshotRefs } from '../../mcp/snapshot.ts';

type AXValue = { type: string; value: string | number | boolean };
type AXNode = {
  nodeId: string;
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
