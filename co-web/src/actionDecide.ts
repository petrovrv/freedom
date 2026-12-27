// SPDX-License-Identifier: AGPL-3.0-or-later
// Yes / No of a confirmation card. The record is bookkeeping, not the grant, but its refusal (expired, already answered,
// the request changed since this card was drawn, no connection) must reach the person and must not open the chat with a
// code reply that the server no longer stands behind.
export async function decideThenReply(record: () => Promise<void>, reply: () => void): Promise<string> {
  try {
    await record();
  } catch (e) {
    return e instanceof Error && e.message ? e.message : String(e || 'error');
  }
  reply();
  return '';
}
