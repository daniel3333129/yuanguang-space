import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ALLOWED: Record<string, string[]> = {
  html: [".html", ".htm", ".zip"],
  godot: [".zip", ".pck", ".exe", ".apk"],
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authErr } = await userClient.auth.getUser();
    if (authErr || !user) {
      return new Response(JSON.stringify({ ok: false, error: "UNAUTHORIZED" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body = await req.json();
    const title = String(body.title ?? "").trim();
    const engine = String(body.engine ?? "");
    const orientation = body.orientation === "portrait" ? "portrait" : "landscape";
    const priceFen = Math.max(0, Math.round(Number(body.price_fen ?? 0)));
    const artifactPath = String(body.artifact_path ?? "").trim();
    const artifactName = String(body.artifact_name ?? "").trim();
    const description = String(body.description ?? "").trim();

    if (!title || !ALLOWED[engine] || !artifactPath || !artifactName) {
      return new Response(JSON.stringify({ ok: false, error: "INVALID_PAYLOAD" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const lower = artifactName.toLowerCase();
    if (!ALLOWED[engine].some((ext) => lower.endsWith(ext))) {
      return new Response(JSON.stringify({ ok: false, error: "ENGINE_ARTIFACT_MISMATCH" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data, error } = await userClient
      .from("games")
      .insert({
        publisher_id: user.id,
        title,
        description,
        engine,
        orientation,
        price_fen: priceFen,
        source_platform: "yuanguang_space",
        artifact_path: artifactPath,
        artifact_name: artifactName,
        is_published: true,
      })
      .select()
      .single();

    if (error) {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ ok: true, game: data }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
