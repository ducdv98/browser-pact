export const placeholderToolError = 'INTERNAL: Not implemented in this build.';

export function isPlaceholderFailure(error: Error): boolean {
  if ('code' in error && error.code === 'ERR_ASSERTION') {
    return 'actual' in error && error.actual === placeholderToolError;
  }
  return error.message === placeholderToolError;
}

// Use for an absent planned surface after the existing harness has started.
export function missingFeature(feature: string): never {
  throw Object.assign(new Error(placeholderToolError), { missingFeature: feature });
}
