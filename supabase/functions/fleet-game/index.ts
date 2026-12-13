import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("FLEET_ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const allowedActions = new Set([
  "create",
  "join",
  "state",
  "place_fleet",
  "shot",
  "airstrike",
  "torpedo",
  "recon",
]);

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply({ error: "POST only, captain." }, 405);

  const authHeader = request.headers.get("Authorization");
  const token = authHeader?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return reply({ error: "Sign in first." }, 401);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceKey) throw new Error("Supabase function secrets are missing.");

    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: { user }, error: authError } = await authClient.auth.getUser(token);
    if (authError || !user) return reply({ error: "That session expired. Sign in again." }, 401);

    const body = await request.json();
    if (!body || typeof body !== "object" || !allowedActions.has(body.action)) {
      return reply({ error: "That move is not on the menu." }, 400);
    }

    // The browser gets to draw the explosions. The database gets to decide who got hit.
    const server = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await server.rpc("fleet_game_action", {
      p_action: body.action,
      p_user_id: user.id,
      p_game_id: body.game_id ?? null,
      p_code: typeof body.code === "string" ? body.code.trim().toUpperCase() : null,
      p_nation: body.nation === "russia" ? "russia" : "usa",
      p_payload: body.payload && typeof body.payload === "object" ? body.payload : {},
    });

    if (error) {
      console.warn("Fleet move bounced:", error.message);
      return reply({ error: error.message }, 400);
    }
    return reply(data);
  } catch (error) {
    console.error("Fleet server had a small wobble:", error);
    return reply({ error: "Server hiccup. Try that move again." }, 500);
  }
});
