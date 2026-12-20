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
