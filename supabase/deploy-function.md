# Deploy the Edge Functions with a .env file

1. Copy the template and fill it in (on your computer, not in a chat):
   cp .env.example supabase/.env

2. Install and log in to the Supabase CLI (or put `npx` in front of each command):
   npm install -g supabase
   supabase login
   supabase link --project-ref lmufnhkhsyvktxcthjxl

3. Upload all the secrets at once, then deploy:
   supabase secrets set --env-file supabase/.env
   supabase functions deploy start-deposit
   supabase functions deploy paystack-webhook --no-verify-jwt

4. Paystack test webhook URL:
   https://lmufnhkhsyvktxcthjxl.supabase.co/functions/v1/paystack-webhook
