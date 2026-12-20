import type { InputStep, JsonObject } from './protocol.ts';

export interface Point { x: number; y: number }

const MOVE_STEPS = 8;

function mouse(drag: InputStep['drag'], params: JsonObject, delayMs?: number): InputStep {
  return { method: 'Input.dispatchMouseEvent', params, ...(drag ? { drag } : {}), ...(delayMs ? { delayMs } : {}) };
}

export function buildDragPaths(from: Point, to: Point): { pointer: InputStep[]; native: InputStep[] } {
  const pointer: InputStep[] = [
    mouse(undefined, { type: 'mouseMoved', x: from.x, y: from.y, button: 'none', buttons: 0 }),
    mouse(undefined, { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 }),
  ];
  for (let i = 1; i <= MOVE_STEPS; i += 1) {
    const t = i / MOVE_STEPS;
    pointer.push(mouse('pointer', {
      type: 'mouseMoved', x: Math.round(from.x + (to.x - from.x) * t), y: Math.round(from.y + (to.y - from.y) * t),
      button: 'left', buttons: 1,
    }, 10));
  }
  pointer.push(mouse('pointer', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 }));
  const native = (['dragEnter', 'dragOver', 'drop'] as const).map((type): InputStep => ({
    method: 'Input.dispatchDragEvent', drag: 'native', params: { type, x: to.x, y: to.y },
  }));
  return { pointer, native };
}

export function dragCancelStep(at: Point, data: JsonObject): InputStep {
  return { method: 'Input.dispatchDragEvent', drag: 'native', params: { type: 'dragCancel', x: at.x, y: at.y, data } };
}
