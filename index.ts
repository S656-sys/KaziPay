// Receives Paystack webhooks. Deploy WITHOUT JWT checks, because Paystack does not send a Supabase token:
//   supabase functions deploy paystack-webhook --no-verify-jwt
// Security comes from the signature check below plus a second confirmation call to Paystack.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const enc = new TextEncoder();

async function hmacSha512(secret: string, body: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('PAYSTACK_SECRET_KEY')!;
  const raw = await req.text(); // must be the untouched body for the signature to match
  const sig = req.headers.get('x-paystack-signature') ?? '';
  if (!same(await hmacSha512(secret, raw), sig)) return new Response('bad signature', { status: 401 });

  const evt = JSON.parse(raw);
  if (evt.event !== 'charge.success') return new Response('ignored');
  const ref = evt.data?.reference as string;
  if (!ref) return new Response('no reference');

  // Never fund on the webhook body alone: ask Paystack for the final status.
  const v = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`, {
    headers: { Authorization: `Bearer ${secret}` },
  }).then((r) => r.json()).catch(() => null);
  if (!v) return new Response('verify unavailable, retry', { status: 500 }); // Paystack will resend
  if (!v.status || v.data?.status !== 'success' || v.data?.currency !== 'KES') {
    console.error('not a successful KES payment', ref);
    return new Response('not verified');
  }

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data, error } = await db.rpc('fund_campaign', {
    p_reference: ref,
    p_paid: (v.data.amount / 100).toFixed(2), // cents back to KES
  });
  if (error) {
    console.error('fund_campaign failed', ref, error.message);
    return new Response('retry', { status: 500 });
  }
  console.log('fund_campaign', ref, data); // funded, already_processed, amount_mismatch, ...
  return new Response('ok');
});
