import type { OperationArgs } from '../../../shared/protocol.ts';

/** What a capture takes, for both ways of taking one. */
export type CaptureArgs = OperationArgs['screenshot'] & {
  format?: 'png' | 'jpeg' | 'webp';
  quality?: number;
  fullPage?: boolean;
  clip?: { x: number; y: number; width: number; height: number };
  hiDpi?: boolean;
  includeOverlay?: boolean;
  preview?: boolean;
};

export const PREVIEW_WIDTH = 320;
export const PREVIEW_QUALITY = 0.55;
