export interface Point { x: number; y: number }
export interface FrameBox { width: number; height: number; quad: [Point, Point, Point, Point] | Point[] }

/** Maps a point in the parent's coordinates into a frame's content box, undoing a 2D transform. */
export function toFramePoint(point: Point, box: FrameBox, allowOutside = false): Point | null {
  const [p0, p1, , p3] = box.quad;
  const u = { x: p1.x - p0.x, y: p1.y - p0.y };
  const v = { x: p3.x - p0.x, y: p3.y - p0.y };
  const d = { x: point.x - p0.x, y: point.y - p0.y };
  // The sides of a skewed frame are not at right angles, so solve d = across * u + down * v.
  const area = u.x * v.y - u.y * v.x;
  if (area === 0) return null;
  const across = (d.x * v.y - d.y * v.x) / area;
  const down = (u.x * d.y - u.y * d.x) / area;
  if (!allowOutside && (across < 0 || across > 1 || down < 0 || down > 1)) return null;
  return { x: across * box.width, y: down * box.height };
}

export interface RoutedDocument { documentId: string; focusedChild?: string; sessionId?: string }
export interface RoutingState {
  documents: RoutedDocument[];
  top: string;
  hit: string;
  capturedPointer?: string;
  ongoingTouch?: string;
}

export function routeInputDocument(
  step: { method: string; params: Record<string, unknown> }, state: RoutingState,
): string {
  const type = String(step.params.type ?? '');
  switch (step.method) {
    case 'Input.dispatchKeyEvent':
    case 'Input.insertText':
    case 'Input.imeSetComposition': {
      const byId = new Map(state.documents.map((doc) => [doc.documentId, doc]));
      let id = state.top;
      for (let depth = 0; depth < 100; depth += 1) {
        const next = byId.get(id)?.focusedChild;
        if (!next || !byId.has(next)) break;
        id = next;
      }
      return id;
    }
    case 'Input.dispatchMouseEvent': {
      const held = Number(step.params.buttons ?? 0) > 0;
      if (state.capturedPointer && (type === 'mouseReleased' || (type === 'mouseMoved' && held))) {
        return state.capturedPointer;
      }
      return state.hit;
    }
    case 'Input.dispatchTouchEvent':
      // A second finger also goes to the document of the first.
      return state.ongoingTouch ?? state.hit;
    default:
      return state.hit;
  }
}
