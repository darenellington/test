-- Run ONCE in the Supabase SQL editor after the app is deployed.
-- Replace the two placeholders. Vercel Hobby cron only runs once a day, so this
-- per-minute job is what closes rounds on time when nobody has the game open.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'group-chaos-tick',
  '* * * * *',
  $$ select net.http_post(
       url := 'https://YOUR-APP.vercel.app/api/cron/tick',
       headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET', 'Content-Type', 'application/json'),
       body := '{}'::jsonb
     ) $$
);
