// Receives Paystack webhooks. A campaign goes live only here, after the signature,
// a server-side re-check with Paystack, and the amount all agree.
import { createClient } from 'npm:@supabase/supabase-js@2';

// Prefers the new secret key (SUPABASE_SECRET_KEYS), falls back to the legacy service_role key.
function adminClient() {
  let key: string | undefined;
  try { key = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}')['default']; } catch (_) { /* fall back */ }
  return createClient(Deno.env.get('SUPABASE_URL')!, key ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
}

const enc = new TextEncoder();

async function hmacHex(secret: string, data: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function validSignature(req: Request, raw: Uint8Array): Promise<boolean> {
  const whsec = Deno.env.get('PAYSTACK_WEBHOOK_SECRET');          // whsec_..., from the Paystack dashboard
  const header = req.headers.get('paystack-signature');
  if (header && whsec) {
    // New scheme: header "t=<unix>,v1=<kid>:<hex>". Signed text is "<t>." + raw body.
    let t: string | null = null;
    const sigs: string[] = [];
    for (const part of header.split(',')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
      if (k === 't') { if (t !== null || !/^[0-9]+$/.test(v)) return false; t = v; }
      else if (k === 'v1') { const j = v.indexOf(':'); if (j >= 0) sigs.push(v.slice(j + 1)); }
    }
    if (t === null || sigs.length === 0) return false;
    if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;   // replay window
    const prefix = enc.encode(t + '.');
    const msg = new Uint8Array(prefix.length + raw.length);
    msg.set(prefix); msg.set(raw, prefix.length);
    const expected = await hmacHex(whsec, msg);
    return sigs.some((s) => safeEqual(expected, s));
  }
  // Older scheme (deprecated by Paystack): hex HMAC-SHA512 of the raw body with the secret key.
  const legacy = req.headers.get('x-paystack-signature');
  const sk = Deno.env.get('PAYSTACK_SECRET_KEY');
  if (!legacy || !sk) return false;
  return safeEqual(await hmacHex(sk, raw), legacy);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await validSignature(req, raw))) return new Response('Bad signature', { status: 401 });

  const evt = JSON.parse(new TextDecoder().decode(raw));
  if (evt.event !== 'charge.success') return new Response('ok');
  const reference: string | undefined = evt.data?.reference;
  if (!reference) return new Response('ok');

  const admin = adminClient();
  const { data: pay } = await admin.from('payments').select('amount, status').eq('reference', reference).maybeSingle();
  if (!pay || pay.status === 'success') return new Response('ok');   // not ours, or already done

  // Never trust the webhook body alone: ask Paystack for the final status.
  const v = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${Deno.env.get('PAYSTACK_SECRET_KEY')}` },
  }).then((r) => r.json()).catch(() => null);
  const d = v?.data;
  const expectedCents = Math.round(Number(pay.amount) * 100);
  if (!(v?.status && d?.status === 'success' && d.currency === 'KES' && d.amount === expectedCents)) {
    console.error('verification mismatch', reference, d?.status, d?.currency, d?.amount, expectedCents);
    return new Response('ok');                                        // stop retries, check the logs
  }

  const { error } = await admin.rpc('confirm_deposit', { p_reference: reference, p_amount: Number(pay.amount) });
  if (error) { console.error('confirm_deposit failed', error); return new Response('retry', { status: 500 }); }
  return new Response('ok');
});
