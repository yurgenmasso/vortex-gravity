/* ============================================================
   VORTEX Gravity — Provider Adapter & Payload Sanitizer
   Módulo puro (sin DOM ni Electron) para los 6 proveedores Cloud Free:
   cerebras, gemini, openrouter, mistral, groq, sambanova
   ============================================================ */

const PROVIDER_PRIORITY = Object.freeze([
  "cerebras",
  "gemini",
  "openrouter",
  "mistral",
  "groq",
  "sambanova",
]);

const CLOUD_FREE_PROVIDERS = Object.freeze({
  openrouter: Object.freeze({
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    host: "openrouter.ai",
    defaultModels: Object.freeze(["openrouter/free"]),
    hint: "Enrutador cloud gratuito (openrouter/free y modelos :free)",
  }),
  gemini: Object.freeze({
    id: "gemini",
    name: "Google AI Studio / Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    host: "generativelanguage.googleapis.com",
    defaultModels: Object.freeze([
      "gemini-helium",
      "gemini-4-hydrogen",
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
    ]),
    hint: "Google AI Studio compatible con OpenAI",
  }),
  cerebras: Object.freeze({
    id: "cerebras",
    name: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    host: "api.cerebras.ai",
    defaultModels: Object.freeze(["qwen-3.8-27b", "gpt-oss-120b"]),
    hint: "Alta velocidad y cuota estable para tool calling",
  }),
  groq: Object.freeze({
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    defaultModels: Object.freeze([
      "openai/gpt-oss-120b",
      "qwen/qwen3.8-27b",
      "openai/gpt-oss-20b",
    ]),
    hint: "Inferencia ultrarrápida (tier gratuito)",
  }),
  mistral: Object.freeze({
    id: "mistral",
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    host: "api.mistral.ai",
    defaultModels: Object.freeze(["mistral-small-latest"]),
    hint: "Tier gratuito experimental de Mistral",
  }),
  sambanova: Object.freeze({
    id: "sambanova",
    name: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    host: "api.sambanova.ai",
    defaultModels: Object.freeze([
      "gpt-oss-120b",
      "gemma-4-31B-it",
      "GLM-5.3",
      "MiniMax-M3.1-Flash",
    ]),
    hint: "Modelos open-weights rápidos (nombres sensibles a mayúsculas)",
  }),
});

const CLOUD_ALLOWED_HOSTS = new Set(
  Object.values(CLOUD_FREE_PROVIDERS).map((p) => p.host)
);

const KNOWN_PROVIDER_PREFIX_RE = /^(openrouter|gemini|cerebras|groq|mistral|sambanova|vortex_gateway|ollama|local)::/i;

function isAllowedCloudHost(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== "443") return false;
    return CLOUD_ALLOWED_HOSTS.has(u.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

/**
 * Une de forma segura una URL base y un segmento relativo sin truncar
 * el path base (ej. /openai/v1 + models -> /openai/v1/models).
 */
function joinApiUrl(baseUrl, relativePath) {
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  const cleanRel = String(relativePath || "").trim().replace(/^\/+/, "");
  if (!cleanBase) {
    throw new Error("URL base vacía");
  }
  const combined = cleanRel ? `${cleanBase}/${cleanRel}` : cleanBase;
  return new URL(combined).toString();
}

/**
 * Garantiza que nunca se envíen prefijos internos (openrouter::, groq::, etc.)
 * en el campo `model` hacia el proveedor, preservando mayúsculas/minúsculas exactas.
 */
function stripModelPrefix(rawModelId) {
  const s = String(rawModelId || "").trim();
  if (!s) return "";
  return s.replace(KNOWN_PROVIDER_PREFIX_RE, "");
}

function getProviderMeta(providerId) {
  const key = String(providerId || "").toLowerCase().trim();
  return CLOUD_FREE_PROVIDERS[key] || null;
}

function buildProviderHeaders(providerId, apiKey, opts = {}) {
  const key = String(providerId || "").toLowerCase().trim();
  const stream = opts.stream === true;
  const headers = {
    "Content-Type": "application/json",
    Accept: stream ? "text/event-stream" : "application/json",
  };
  if (stream) {
    headers["Cache-Control"] = "no-cache";
  }
  if (apiKey && String(apiKey).trim()) {
    headers["Authorization"] = `Bearer ${String(apiKey).trim()}`;
  }
  if (key === "openrouter") {
    headers["HTTP-Referer"] = "https://vortexcore.space";
    headers["X-Title"] = "VORTEX Gravity";
  }
  return headers;
}

const GROQ_EXCLUDED_PATTERNS = [
  /whisper/i,
  /\btts\b/i,
  /playai/i,
  /orpheus/i,
  /guard/i,
  /safeguard/i,
  /prompt-guard/i,
  /embed/i,
  /moderation/i,
  /distil-whisper/i,
];

const GROQ_PREFERRED_MODELS = [
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
];

function filterGroqChatModels(rawModels) {
  const list = Array.isArray(rawModels) ? rawModels : [];
  const filtered = [];
  const seen = new Set();
  for (const item of list) {
    const id = typeof item === "string" ? item.trim() : String((item && (item.id || item.name)) || "").trim();
    if (!id || seen.has(id)) continue;
    if (GROQ_EXCLUDED_PATTERNS.some((re) => re.test(id))) continue;
    seen.add(id);
    filtered.push(id);
  }
  filtered.sort((a, b) => {
    const ia = GROQ_PREFERRED_MODELS.indexOf(a);
    const ib = GROQ_PREFERRED_MODELS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return 0;
  });
  return filtered;
}

function cloneAndNormalizeMessages(messages, { stripName = false } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const out = [];
  for (const msg of list) {
    if (!msg || typeof msg !== "object") continue;
    const copy = { ...msg };
    if (stripName) {
      delete copy.name;
    }
    if (copy.content === undefined || copy.content === null) {
      copy.content = "";
    }
    out.push(copy);
  }
  return out;
}

/**
 * Sanitiza estrictamente el payload JSON antes de enviarlo a cada proveedor cloud.
 */
function sanitizePayloadForProvider(providerId, rawPayload = {}) {
  const key = String(providerId || "").toLowerCase().trim();
  const meta = getProviderMeta(key);
  const input = rawPayload && typeof rawPayload === "object" ? rawPayload : {};

  let model = stripModelPrefix(input.model);
  if (!model && meta && meta.defaultModels.length > 0) {
    model = meta.defaultModels[0];
  }

  const hasTools = Array.isArray(input.tools) && input.tools.length > 0;
  const base = {
    model,
    messages: cloneAndNormalizeMessages(input.messages, { stripName: key === "groq" }),
    stream: Boolean(input.stream),
  };

  if (typeof input.temperature === "number" && Number.isFinite(input.temperature)) {
    base.temperature = input.temperature;
  }
  if (typeof input.max_tokens === "number" && Number.isFinite(input.max_tokens) && input.max_tokens > 0) {
    base.max_tokens = Math.floor(input.max_tokens);
  }
  if (typeof input.top_p === "number" && Number.isFinite(input.top_p)) {
    base.top_p = input.top_p;
  }
  if (input.stop !== undefined) {
    base.stop = input.stop;
  }
  if (hasTools) {
    base.tools = input.tools;
    base.tool_choice = input.tool_choice !== undefined ? input.tool_choice : "auto";
  }
  if (input.response_format !== undefined) {
    base.response_format = input.response_format;
  }

  // Reglas estrictas por proveedor
  switch (key) {
    case "openrouter": {
      if (!base.model) base.model = "openrouter/free";
      if (input.n !== undefined) base.n = input.n;
      delete base.tool_stream;
      break;
    }

    case "cerebras": {
      base.n = 1;
      delete base.tool_stream;
      delete base.logprobs;
      delete base.top_logprobs;
      delete base.logit_bias;
      delete base.reasoning_effort;
      if (hasTools) {
        // Cerebras: NUNCA enviar response_format cuando tools esté presente
        delete base.response_format;
      }
      break;
    }

    case "gemini": {
      // Preservar modelId exacto; eliminar reasoning_effort salvo en gemini-helium
      if (input.reasoning_effort !== undefined) {
        if (base.model === "gemini-helium") {
          base.reasoning_effort = input.reasoning_effort;
        }
      }
      delete base.tool_stream;
      delete base.logprobs;
      delete base.top_logprobs;
      delete base.logit_bias;
      break;
    }

    case "groq": {
      // Eliminar obligatoriamente logprobs, logit_bias, top_logprobs y messages[].name; forzar n: 1
      base.n = 1;
      delete base.logprobs;
      delete base.logit_bias;
      delete base.top_logprobs;
      delete base.tool_stream;
      delete base.reasoning_effort;
      break;
    }

    case "mistral": {
      if (!base.model) base.model = "mistral-small-latest";
      delete base.logprobs;
      delete base.logit_bias;
      delete base.top_logprobs;
      delete base.tool_stream;
      delete base.reasoning_effort;
      delete base.n;
      break;
    }

    case "sambanova": {
      // Preservar mayúsculas/minúsculas exactas del modelo.
      // Eliminar parámetros no estándar y NUNCA enviar presence_penalty/frequency_penalty != 0.
      delete base.tool_stream;
      delete base.reasoning_effort;
      delete base.logprobs;
      delete base.top_logprobs;
      delete base.logit_bias;
      delete base.n;
      delete base.store;
      delete base.metadata;
      delete base.parallel_tool_calls;
      delete base.seed;
      delete base.user;
      delete base.service_tier;
      if (input.presence_penalty === 0) {
        base.presence_penalty = 0;
      } else {
        delete base.presence_penalty;
      }
      if (input.frequency_penalty === 0) {
        base.frequency_penalty = 0;
      } else {
        delete base.frequency_penalty;
      }
      break;
    }

    default: {
      delete base.tool_stream;
      break;
    }
  }

  return base;
}

/**
 * Redacta secretos, API keys y cabeceras Authorization de textos de error o trazas.
 */
function redactSecrets(text, knownSecrets = []) {
  let out = String(text == null ? "" : text);
  if (Array.isArray(knownSecrets)) {
    for (const sec of knownSecrets) {
      if (typeof sec === "string" && sec.trim().length >= 6) {
        out = out.split(sec.trim()).join("[REDACTED_KEY]");
      }
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  out = out.replace(/Authorization\s*:\s*[^\r\n,;}"]+/gi, "Authorization: [REDACTED]");
  out = out.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  out = out.replace(/\bgsk_[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  out = out.replace(/\bcsk-[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  out = out.replace(/\bAIza[A-Za-z0-9_-]{6,}/g, "[REDACTED_KEY]");
  out = out.replace(/\bvk_[A-Za-z0-9_.-]{6,}/g, "[REDACTED_KEY]");
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
  return out;
}

module.exports = {
  PROVIDER_PRIORITY,
  CLOUD_FREE_PROVIDERS,
  CLOUD_ALLOWED_HOSTS,
  GROQ_PREFERRED_MODELS,
  isAllowedCloudHost,
  joinApiUrl,
  stripModelPrefix,
  getProviderMeta,
  buildProviderHeaders,
  filterGroqChatModels,
  sanitizePayloadForProvider,
  redactSecrets,
};
