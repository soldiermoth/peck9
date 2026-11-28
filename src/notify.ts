// "Your turn" emails for turn-by-turn play. Uses Resend (https://resend.com) if RESEND_API_KEY is set;
// otherwise just logs. Swap this one function for SMS, push, etc.

export async function notifyTurn(to: string, playerName: string, subject: string, link: string) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || 'Play Nine <onboarding@resend.dev>';
  if (!key) { console.log(`[notify] (no RESEND_API_KEY) ${to}: ${subject}`); return; }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to, subject,
      html: `<p>Hi ${escape(playerName)},</p><p>${escape(subject)}.</p><p><a href="${link}">Take your turn &rarr;</a></p>`,
    }),
  });
  if (!res.ok) console.error('[notify] failed', res.status, await res.text());
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
