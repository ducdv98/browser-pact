import type { SpaceSummary } from '../../shared/protocol.ts';

export function spaceSummary(changes: Partial<SpaceSummary> = {}): SpaceSummary {
  return {
    spaceId: 1, name: 'Checkout', windowId: 10, groupId: null, createdBy: 'agent',
    createdAt: 1_000, isolation: 'shared-profile', owner: 'agent-a', ownerName: 'Codex 2',
    ownerConnected: true, control: 'AGENT_CONTROL', userReason: null, actionRequired: null,
    statusText: 'Checking the cart', error: null,
    tabs: [{ tabId: 11, openedBy: 'agent', managed: true, active: true,
      url: 'https://shop.example/cart?token=secret#private', title: 'Your cart' }],
    ...changes,
  };
}

export const noReclaim = { agentKey: null, proof: null };
export const reclaim = { agentKey: 'agent-a', proof: 'proof-a' };

export function savedSpace() {
  return {
    id: 1, name: 'Checkout', windowId: 10, createdBy: 'agent' as const,
    createdAt: 1_000, reclaim,
    tabs: [{ tabId: 11, openedBy: 'agent' as const, managed: true, active: true, url: 'https://shop.example/cart' }],
  };
}
