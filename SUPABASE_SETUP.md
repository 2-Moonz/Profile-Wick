# Getting online matches running

The game now has two modes: online rooms (authoritative Supabase game rules) and the old local computer match. Online accounts are anonymous, so players do not need to make passwords just to sink a destroyer.

## 1. Make a Supabase project

Create a project in Supabase, then open **Authentication → Providers → Anonymous Sign-Ins** and enable anonymous sign-in. The browser keeps that anon identity in local storage so a refresh does not turn a player into a new person.

## 2. Create the database bits

Run `supabase/migrations/202612110001_fleet_multiplayer.sql` in the Supabase SQL Editor, or apply it with the Supabase CLI. It creates the room/player/shot tables, enables RLS, and exposes no direct table access to browser roles. The only game transition RPC is executable by `service_role`, which never leaves the Edge Function.

With the CLI installed, the usual local sequence is: `supabase login`, `supabase link --project-ref YOUR_PROJECT_REF`, then `supabase db push`.

## 3. Deploy the server function

Deploy the `fleet-game` function from `supabase/functions/fleet-game` with `supabase functions deploy fleet-game`. Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` inside Edge Functions. Do not copy the service-role key into any frontend file, ever.

For production, set the Edge Function secret `FLEET_ALLOWED_ORIGIN` to the exact origin hosting the game, for example `https://your-site.example`. It defaults to `*` for local testing, which is convenient and less cute in production.

## 4. Add the public browser keys

Copy the project's **Project URL** and **anon / publishable key** into `assets/supabase-config.js`. Those values are meant to be public. The service-role key is not.

Serve the site over HTTP(S) rather than opening `index.html` as a `file://` URL. Static hosting such as GitHub Pages works. Open the game in two separate browser profiles, create a room in one, share its code, and join from the other.

## What the server checks

Fleet shape, overlap, bounds, turns, repeat shots, strike target count, torpedo count/damage, carrier/submarine availability, recon usage, submarine contact, hits, and win state are decided in one locked Postgres transaction. The state response only includes your own fleet, your shot history, incoming shots, and enemy ships that have sunk. It does not hand the opponent's hidden coordinates to the browser. The client animates the result; it does not get to vote on it.
