/** What the Agent is told when a dialog of Chrome holds its input back. `earlier`: some input of the same action went out before. */
export const inputBlockedMessage = (earlier: boolean) => 'Chrome dropped the input: a Chrome dialog is probably open on this tab. ' + (earlier
  ? 'Some earlier input of this action went out; check the page before retrying, and hand off so the Person can close the dialog.'
  : 'Hand off so the Person can close it, then retry.');
