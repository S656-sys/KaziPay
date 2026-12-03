# KaziPay
Earn on social tasks
# Step 2 setup: funding campaigns with Paystack

## 1. Paystack
- Use a Paystack Kenya account. In the dashboard, Preferences, turn on Mobile Money (M-PESA).
- Stay in test mode first. Copy your test secret key (sk_test_...).
- Developers > API configuration: generate a **webhook signing secret** (whsec_...) for test mode.
- Look up Paystack's Kenya test payment details in their docs before testing STK push.

## 2. Database
Run `step2.sql` in the Supabase SQL Editor (after `schema.sql`).

## 3. Edge Functions (Supabase CLI)
```
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set PAYSTACK_SECRET_KEY=sk_test_xxx PAYSTACK_WEBHOOK_SECRET=whsec_xxx SITE_URL=https://your-site.example
supabase functions deploy start-deposit
supabase functions deploy paystack-webhook --no-verify-jwt
```
SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided to functions automatically.
The webhook is called by Paystack, not a signed-in user, so it must be deployed with `--no-verify-jwt`.
Its safety comes from the signature check and the server-side verify call inside the function.

## 4. Webhook URL
Paystack dashboard > Developers > API configuration > test webhook URL:
`https://YOUR_PROJECT_REF.supabase.co/functions/v1/paystack-webhook`

## 5. Frontend
Put your Supabase URL and anon key in `advertiser.html` (same as `index.html`) and host it beside `index.html`.

## 6. Try it
1. Sign in on index.html, then open advertiser.html.
2. Create a small campaign and fund it with M-Pesa. The status flips to live when the webhook confirms.
3. In the SQL Editor, check `payments` (status success) and `ledger` (deposit + escrow rows).

## Going live
Switch to live keys and the live webhook URL and secret. Paystack's fees come out of your side, so check that the 25% platform fee covers them at small campaign sizes.
