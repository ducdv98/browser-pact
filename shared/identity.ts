export const PRODUCT_NAME = 'browser-pact';
export const NATIVE_HOST_NAME = 'dev.browser_pact.broker';
export const MCP_SERVER_NAME = PRODUCT_NAME;

export const ENV_PREFIX = 'BROWSER_PACT_';
export const STATE_FOLDER_ENV = `${ENV_PREFIX}HOME`;

export function resolveStateFolder(
  homeDirectory: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  return env[STATE_FOLDER_ENV] ?? `${homeDirectory.replace(/\/+$/, '')}/.browser-pact`;
}

/** The Agent name as the Person sees it. */
export function cleanAgentName(name: string): string {
  return name.replace(/[^\w .:@#()-]/g, '').slice(0, 64) || 'agent';
}

export const EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtGOLRz8NunhJKIuDG3J9ktx1Ky8O+QqV6C9JqbpY4sPATbUylbN9' +
  'tD3ctiImnCUMRN5Wi8VjKrTWcIcDUpKSL1hTcGE05/3Jb5k8sRqfrEmgpsc6QKq8hxfVTN9geGPr+l9O42Zv84AyeiKWV+' +
  'NBzvwUbHHz+9g8qF7z8EampJ7DfT8DN75sfIRl2SbvMNI5bhNhB5aNI0j7sJ/RevcnIEPqA1G9sw/goq5NQkFZdqI8ytc14' +
  'Cr6f7hX6U9FoleRy5xX22jiCfHVs/tgVcoEud+Ljo2znvNH8h4vVUIK5Rz+mn6mGu/gVt9YvzQZtVXUlGGF8PIElZVbWWxX7bKApwIDAQAB';
export const EXTENSION_ID = 'bboaejlofhalolhoecncfilkhiihdkfi';
export const FIREFOX_EXTENSION_ID = 'browser-pact@browser-pact.dev';
