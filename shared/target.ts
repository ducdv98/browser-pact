/** How a selector target is described between the tools, the Broker and the scripts that look for it. */

export type TargetSpec = { kind: 'text' | 'exact' | 'xpath' | 'css'; value: string };

export interface MatchInfo {
  role: string;
  ariaLabel?: string;
  text?: string;
  field: boolean;
  password: boolean;
  containsField: boolean;
  visible: boolean;
}
