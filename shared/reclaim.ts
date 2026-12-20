import type { ControlSnapshot } from './protocol.ts';
import { ProtocolFailure } from './protocol-error.ts';

export type Reclaim = { agentKey: string; proof: string } | { agentKey: null; proof: null };
const noReclaim: Reclaim = { agentKey: null, proof: null };

export function mayReclaim(reclaim: Reclaim, agentKey: string | null, proof?: string | null) {
  return !!agentKey && !!proof && reclaim.agentKey === agentKey && reclaim.proof === proof;
}

export function reclaimForSave({ control, userReason, owner, ownerProof, reclaim }: ControlSnapshot & {
  ownerProof?: string;
  reclaim?: Reclaim;
}): Reclaim {
  if (control === 'AGENT_CONTROL' || userReason === 'handoff') {
    return owner && ownerProof ? { agentKey: owner, proof: ownerProof } : noReclaim;
  }
  if (control === 'USER_CONTROL' && userReason === 'released') return reclaim ?? noReclaim;
  return noReclaim;
}

export function assignReclaim(_previous: Reclaim | undefined, connection: {
  agentKey: string;
  reconnectProof?: string;
}): Extract<Reclaim, { agentKey: string }> {
  if (!connection.reconnectProof) {
    throw new ProtocolFailure({
      code: 'UNAUTHORIZED', message: 'The native host must be updated before assigning a restored Space.',
    });
  }
  return { agentKey: connection.agentKey, proof: connection.reconnectProof };
}
