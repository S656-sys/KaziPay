// Starts an M-Pesa STK push (via Paystack) to fund a draft campaign.
// Deploy: supabase functions deploy start-deposit
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const MAX_TOTAL = 150000; // KES per M-Pesa transaction (Safaricom limit, per Paystack)
const MIN_TOTAL = 3;      // Paystack's KES minimum

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;

  // 1. Who is calling? Use their own login token.
  const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ error: 'Sign in first.' }, 401);

  const { campaign_id } = await req.json().catch(() => ({}));
  if (!campaign_id) return json({ error: 'campaign_id is required.' }, 400);

  // 2. Server-side checks use the service role. Money amounts come from the database, never from the browser.
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: c } = await db.from('campaigns').select('id,status')
    .eq('id', campaign_id).eq('advertiser_id', user.id).maybeSingle();
  if (!c) return json({ error: 'Campaign not found.' }, 404);
  if (c.status !== 'draft') return json({ error: 'This campaign is already funded.' }, 409);

  const { data: cost } = await db.rpc('campaign_cost', { p_campaign: campaign_id });
  const total = Number(cost?.[0]?.total);
  if (!(total >= MIN_TOTAL)) return json({ error: 'Invalid amount.' }, 400);
  if (total > MAX_TOTAL) {
    return json({ error: `M-Pesa allows up to KES ${MAX_TOTAL.toLocaleString('en-KE')} per payment. Reduce the quantity or the price.` }, 400);
  }

  // One prompt at a time: the customer has 180 seconds to approve.
  const since = new Date(Date.now() - 3 * 60 * 1000).toISOString();
  const { data: recent } = await db.from('deposits').select('id')
    .eq('campaign_id', campaign_id).eq('status', 'pending').gte('created_at', since).limit(1);
  if (recent?.length) {
    return json({ error: 'A payment prompt was just sent. Check your phone, or try again in 3 minutes.' }, 429);
  }

  const { data: profile } = await db.from('users').select('mpesa_phone,status').eq('id', user.id).single();
  if (!profile || profile.status !== 'active') return json({ error: 'Your account is on hold. Email support.' }, 403);

  // 3. Record the attempt, then ask Paystack to send the STK prompt.
  const reference = 'kp' + crypto.randomUUID().replaceAll('-', '');
  const { error: insErr } = await db.from('deposits')
    .insert({ campaign_id, advertiser_id: user.id, reference, amount: total });
  if (insErr) return json({ error: 'Could not start the payment.' }, 500);

  const res = await fetch('https://api.paystack.co/charge', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Deno.env.get('PAYSTACK_SECRET_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: user.email,
      amount: Math.round(total * 100), // Paystack wants cents
      currency: 'KES',
      reference,
      mobile_money: { phone: '+' + profile.mpesa_phone, provider: 'mpesa' },
    }),
  });
  const out = await res.json().catch(() => ({}));

  if (!res.ok || !out.status) {
    await db.from('deposits').update({ status: 'failed' }).eq('reference', reference);
    return json({ error: out.message ?? 'The payment provider could not start the payment.' }, 502);
  }
  // The campaign only goes live when the webhook confirms the payment.
  return json({ reference, message: out.data?.display_text ?? 'Check your phone and enter your M-Pesa PIN.' });
});
