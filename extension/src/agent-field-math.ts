export function falloff(distance: number) {
  return distance >= 1 ? 0 : (1 - distance * distance) ** 2;
}

export function rippleRadius(seconds: number) {
  return Math.max(0, seconds) * 200;
}

export const ambientFrameMs = 1000 / 30;

export function shouldRequestFrame(state: {
  visible: boolean;
  reducedMotion: boolean;
  paused: boolean;
  settled: boolean;
  pointerActive: boolean;
  elapsedMs: number;
}) {
  return state.visible && !state.reducedMotion && !state.paused
    && (!state.settled || state.pointerActive || state.elapsedMs >= ambientFrameMs);
}

interface Spring {
  position: number;
  velocity: number;
}

export function springStep({ position, velocity }: Spring, goal: number, seconds: number): Spring {
  const omega = 16;
  const displacement = position - goal;
  const slope = velocity + omega * displacement;
  const decay = Math.exp(-omega * seconds);
  return {
    position: goal + (displacement + slope * seconds) * decay,
    velocity: (velocity - omega * slope * seconds) * decay,
  };
}
