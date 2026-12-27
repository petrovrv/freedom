// SPDX-License-Identifier: AGPL-3.0-or-later
// Yes / No of a confirmation card. The record is bookkeeping, not the grant, but its refusal (expired, already answered,
// the request changed since this card was drawn, no connection) must reach the person and must not open the chat with a
// code reply that the server no longer stands behind.
const REFUSALS: [string, string][] = [
  ['changed', 'The request changed since this card was shown: the list is reloaded, check it again.'],
  ['expired', 'This request has expired or its chat was archived.'],
  ['already_decided', 'This request already has the opposite decision. Write the code with yes/no in the chat if you changed your mind.'],
  ['already_answered', 'This request was already answered in the chat.'],
  ['forbidden', 'You cannot decide this request.'],
  ['not_found', 'This request no longer exists.'],
];

export function decideError(e: unknown): string {
  const raw = e instanceof Error && e.message ? e.message : String(e || 'error');
  return REFUSALS.find(([code]) => raw.includes(code))?.[1] ?? raw;
}

/** '' when the decision was recorded and the reply opened; else the text to show on the card (the list needs a reload then). */
export async function decideThenReply(record: () => Promise<void>, reply: () => void): Promise<string> {
  try {
    await record();
  } catch (e) {
    return decideError(e);
  }
  reply();
  return '';
}
