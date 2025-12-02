import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Input validation schema
const leadSchema = z.object({
  nome: z.string().max(200).optional(),
  email: z.string().email().max(255).optional(),
  whatsapp: z.string().max(30).optional(),
  placa: z.string().max(10).optional(),
  form_name: z.string().max(50).optional(),
  origem: z.string().max(50).optional(),
  timestamp: z.string().max(50).optional(),
}).passthrough();

const MAX_PAYLOAD_SIZE = 10000; // 10KB limit

function jsonResponse(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function sanitizeString(value: unknown): string | unknown {
  if (typeof value !== "string") return value;
  return value.trim().slice(0, 1000);
}

function sanitizePayload(data: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key.length > 100) continue;
    sanitized[key.slice(0, 100)] = sanitizeString(value);
  }
  return sanitized;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Check content length
    const contentLength = req.headers.get("content-length");
    if (contentLength && parseInt(contentLength) > MAX_PAYLOAD_SIZE) {
      console.warn("❌ Payload too large:", contentLength);
      return jsonResponse({ success: false, error: "Payload too large" }, 400);
    }

    const rawText = await req.text();
    if (rawText.length > MAX_PAYLOAD_SIZE) {
      console.warn("❌ Payload too large after read:", rawText.length);
      return jsonResponse({ success: false, error: "Payload too large" }, 400);
    }

    let rawData: unknown;
    try {
      rawData = JSON.parse(rawText);
    } catch {
      console.warn("❌ Invalid JSON");
      return jsonResponse({ success: false, error: "Invalid JSON" }, 400);
    }

    if (typeof rawData !== "object" || rawData === null) {
      return jsonResponse({ success: false, error: "Invalid payload format" }, 400);
    }

    const sanitized = sanitizePayload(rawData as Record<string, unknown>);

    // Validate against schema
    const validation = leadSchema.safeParse(sanitized);
    if (!validation.success) {
      console.warn("❌ Validation failed:", validation.error.issues);
      return jsonResponse({ success: false, error: "Invalid input data" }, 400);
    }

    // Get webhook URL
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    let webhookUrl = Deno.env.get("AUTOPROTECTA_URL");

    try {
      const { data: settings, error } = await supabase
        .from("app_settings")
        .select("webhook_url")
        .single();

      if (!error && settings?.webhook_url) {
        webhookUrl = settings.webhook_url;
        console.log("📝 Usando webhook_url personalizado do admin");
      }
    } catch {
      console.warn("⚠️ Não foi possível buscar configurações do admin");
    }

    if (!webhookUrl) {
      console.error("❌ AUTOPROTECTA_URL não configurada");
      return jsonResponse({ success: false, error: "AUTOPROTECTA_URL ausente" }, 500);
    }

    const payload = {
      ...sanitized,
      origem: "autoprotecta",
      form_name: sanitized.form_name || "autoprotecta",
      timestamp: sanitized.timestamp || new Date().toISOString(),
    };

    console.log("📤 Enviando para Autoprotecta:", Object.keys(payload).length, "campos");

    const resp = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });

    const text = await resp.text();

    if (!resp.ok) {
      console.error("❌ Erro Apps Script:", text);
      return jsonResponse({ success: false, error: "Apps Script retornou erro" }, 400);
    }

    console.log("✅ Enviado com sucesso para Autoprotecta");

    return jsonResponse({ success: true, message: "Dados enviados para planilha Autoprotecta" });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Erro desconhecido";
    console.error("❌ Erro geral:", errorMessage);
    return jsonResponse({ success: false, error: "Internal server error" }, 500);
  }
});
