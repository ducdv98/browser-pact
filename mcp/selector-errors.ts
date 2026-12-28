import { fail } from './browser-driver.ts';
import type { TargetSpec } from './page-scripts.ts';
import type { ErrorCode } from '../shared/protocol.ts';

export interface TargetError { code: ErrorCode; message: string }

export function staleRef(ref: string): TargetError {
  return {
    code: 'ELEMENT_NOT_FOUND',
    message: `Ref ${ref} is unknown or stale (the page navigated or a newer snapshot replaced it). Take a new browser_snapshot.`,
  };
}

export function removedTarget(): TargetError {
  return {
    code: 'ELEMENT_NOT_FOUND',
    message: 'The element is no longer in the page (it was removed or re-rendered, so this ref is stale). Take a new browser_snapshot.',
  };
}

export function coveredTarget(description: string): TargetError {
  return {
    code: 'ELEMENT_NOT_ACTIONABLE',
    message: `The element is covered by ${description} at its center. Close the covering element or pass force:true.`,
  };
}

export function notFoundTarget(target: string): TargetError {
  return { code: 'ELEMENT_NOT_FOUND', message: `No element matched ${target}. Take a browser_snapshot to see the page.` };
}

export interface Candidate {
  role: string;
  ariaLabel?: string;
  text?: string;
  /** The element is an input, textarea, select or editable. */
  field?: boolean;
  password?: boolean;
  /** The element holds a field among its descendants. */
  containsField?: boolean;
}

/** A name is shown only when it cannot contain a typed value. */
export function safeName(candidate: Candidate): string | undefined {
  if (candidate.field || candidate.password || candidate.containsField) return undefined;
  const name = candidate.ariaLabel || (['button', 'link', 'heading', 'label'].includes(candidate.role) ? candidate.text : undefined);
  const trimmed = name?.replace(/\s+/g, ' ').trim();
  return trimmed ? Array.from(trimmed).slice(0, 60).join('') : undefined;
}

export function ambiguousTarget(target: string, candidates: Candidate[]): TargetError {
  const shown = candidates.slice(0, 5).map((candidate) => {
    const name = safeName(candidate);
    return name === undefined ? candidate.role : `${candidate.role} ${JSON.stringify(name)}`;
  });
  const more = candidates.length > 5 ? ` and ${candidates.length - 5} more` : '';
  return {
    code: 'ELEMENT_AMBIGUOUS',
    message: `${target} matched ${candidates.length} elements; make it unique (use an @ref from browser_snapshot, text="exact text", or a narrower selector). Candidates: ${shown.join('; ')}${more}.`,
  };
}

const PLAYWRIGHT_ONLY = [/>>/, /(^|[\s,>+~])nth=/, /:has-text\(/, /:text\(/, /:visible\b/, /:nth-match\(/];

export function unsupportedSelector(target: string): TargetError {
  const xpath = /^\s*\(*\s*\/\//.test(target);
  return {
    code: 'BAD_REQUEST',
    message: xpath
      ? `${target} looks like an XPath without a prefix. Write xpath=${target}.`
      : `${target} uses syntax that is not supported. Use @ref from browser_snapshot, text=..., text="...", xpath=..., css=..., a plain CSS selector, or x,y.`,
  };
}

/** Returns an error for Playwright-only syntax and unprefixed XPath, else undefined. */
export function checkSelectorSyntax(target: string): TargetError | undefined {
  if (/^(@\d+|text=|xpath=)/.test(target)) return undefined;
  const bare = target.replace(/^css=/, '');
  if (/^\s*\(*\s*\/\//.test(bare) || PLAYWRIGHT_ONLY.some((pattern) => pattern.test(bare))) return unsupportedSelector(target);
  return undefined;
}

export function fromTargetError(error: TargetError): never {
  return fail(error.code, error.message);
}

export type ParsedTarget =
  | { kind: 'ref'; ref: number; text: string }
  | { kind: 'point'; x: number; y: number }
  | { kind: 'spec'; spec: TargetSpec };

export function parseTarget(target: string): ParsedTarget {
  const text = target.trim();
  const ref = /^@(\d+)$/.exec(text);
  if (ref) return { kind: 'ref', ref: Number(ref[1]), text };
  const point = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(text);
  if (point) return { kind: 'point', x: Number(point[1]), y: Number(point[2]) };
  const syntax = checkSelectorSyntax(text);
  if (syntax) fromTargetError(syntax);
  if (text.startsWith('text="') && text.endsWith('"') && text.length >= 7) {
    return { kind: 'spec', spec: { kind: 'exact', value: text.slice(6, -1) } };
  }
  if (text.startsWith('text=')) return { kind: 'spec', spec: { kind: 'text', value: text.slice(5) } };
  if (text.startsWith('xpath=')) return { kind: 'spec', spec: { kind: 'xpath', value: text.slice(6) } };
  if (text.startsWith('css=')) return { kind: 'spec', spec: { kind: 'css', value: text.slice(4) } };
  return { kind: 'spec', spec: { kind: 'css', value: text } };
}
