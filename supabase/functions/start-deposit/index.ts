// Starts an M-Pesa STK push through Paystack for a draft campaign.
// The amount is always computed here from the campaign row. The browser never sends an amount.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('SITE_URL') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) return json({ error: 'Please sign in again.' }, 401);

  const { campaign_id } = await req.json().catch(() => ({}));
  const { data: c } = await admin.from('campaigns')
    .select('id, advertiser_id, quantity, price, status').eq('id', campaign_id).maybeSingle();
  if (!c || c.advertiser_id !== user.id || c.status !== 'draft') {
    return json({ error: 'Campaign not found or already funded.' }, 400);
  }
  const { data: u } = await admin.from('users').select('mpesa_phone, status').eq('id', user.id).single();
  if (!u || u.status !== 'active') return json({ error: 'Your account is on hold. Email us for help.' }, 403);

  // Reuse a charge started in the last 3 minutes instead of sending a second prompt.
  const since = new Date(Date.now() - 3 * 60_000).toISOString();
  const { data: recent } = await admin.from('payments').select('reference')
    .eq('campaign_id', c.id).eq('status', 'pending').gte('created_at', since).limit(1);
  if (recent?.length) return json({ reference: recent[0].reference, message: 'Check your phone for the M-Pesa prompt.' });

  const { data: cost } = await admin.rpc('campaign_cost', { q: c.quantity, p: c.price });
  const reference = 'kp_' + crypto.randomUUID().replaceAll('-', '');
  const { error: insErr } = await admin.from('payments')
    .insert({ reference, user_id: user.id, campaign_id: c.id, amount: cost });
  if (insErr) return json({ error: 'Could not start the payment. Try again.' }, 500);

  const res = await fetch('https://api.paystack.co/charge', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('PAYSTACK_SECRET_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: Math.round(Number(cost) * 100),            // KES is sent in cents
      email: user.email,
      currency: 'KES',
      reference,
      mobile_money: { phone: '+' + u.mpesa_phone, provider: 'mpesa' },
      metadata: { campaign_id: c.id, user_id: user.id },
    }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.status) {
    await admin.from('payments').update({ status: 'failed' }).eq('reference', reference);
    console.error('paystack charge failed', out);
    return json({ error: 'The M-Pesa request failed. Check your number or try again.' }, 502);
  }
  return json({ reference, message: out.data?.display_text ?? 'Check your phone and enter your M-Pesa PIN.' });
});
