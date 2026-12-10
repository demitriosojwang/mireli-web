// Dispatch-room alert channel. Kept separate from passenger SMS templates so
// ops routing (number, sender, priority) can evolve independently.

const OPS_PHONE = process.env.MSAFIRI_OPS_PHONE;

export async function sendRawSmsToOps(message: string): Promise<{ simulated: boolean }> {
  const apiKey = process.env.AFRICASTALKING_API_KEY;
  const username = process.env.AFRICASTALKING_USERNAME;

  if (OPS_PHONE && apiKey && username && username !== 'sandbox') {
    try {
      const res = await fetch('https://api.africastalking.com/version1/messaging', {
        method: 'POST',
        headers: { apiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, to: OPS_PHONE, message }).toString(),
      });
      if (res.ok) return { simulated: false };
    } catch {
      /* fall through to console alert */
    }
  }
  // Always leave a server-side trail even when SMS is unconfigured
  console.warn(`🚨 [OPS ALERT] ${message}`);
  return { simulated: true };
}
