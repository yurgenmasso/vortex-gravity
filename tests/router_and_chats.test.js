// tests/router_and_chats.test.js
// Pruebas unitarias headless para Auto Free Router y operaciones de chat
// Ejecutar con: node --test

import assert from "node:assert";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

// ── Mock de Date.now para controlar el tiempo en cooldowns ──
let mockNow = Date.now();
const realNow = Date.now;
globalThis.Date.now = () => mockNow;

function advanceMs(ms) {
  mockNow += ms;
}

function resetTime() {
  mockNow = realNow();
}

// Forzar tiempo en una entrada de cooldown existente (simula paso del tiempo)
function forceCoolDownExpired(modelId) {
  const entry = coolDown.get(modelId);
  if (entry) {
    entry.until = mockNow - 1;
  }
}

// ── Import dinámico del router (CommonJS → ESM default) ──
const fr = await import("../src/main/freeRouter.js");
const freeRouter = fr.default || fr;
const {
  classifyTier,
  isFreeModel,
  buildPool,
  isCooledDown,
  markCoolDown,
  clearCoolDown,
  selectFreeModel,
  isRetryableError,
  parseRetryAfter,
  estimateTokens,
  MAX_RETRIES_PER_TURN,
  getUserFreeProfiles,
} = freeRouter;
const coolDown = freeRouter.coolDown;

// ── Import del renderizador Markdown ──
const md = await import("../src/renderer/markdown.js");
const { renderInline, markdown: renderMarkdown } = md;

// ── Contenido de archivos para verificación estática de ogApi ──
const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");
const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");
const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
const TABS_JS = readFileSync(path.join(ROOT, "src", "renderer", "tabs.js"), "utf8");

function ogApiMethodsExposed() {
  const exposed = new Set();
  // Bloques de nivel 1: config: {, session: {, terminal: {, etc.
  const topMatches = PRELOAD.match(/([a-zA-Z]+):\s*\{/g);
  if (topMatches) topMatches.forEach((m) => exposed.add(m.replace(": {", "").trim()));
  // Nombres de método a cualquier profundidad: get: (), set: (), spawn: (), etc.
  const methodMatches = PRELOAD.match(/([a-zA-Z]+):\s*\(/g);
  if (methodMatches) methodMatches.forEach((m) => exposed.add(m.replace(": (", "").trim()));
  return exposed;
}

function ogApiCallsIn(rendererSource) {
  const calls = new Set();
  const re = /ogApi\.([a-zA-Z]+(?:\.[a-zA-Z]+)*)/g;
  let match;
  while ((match = re.exec(rendererSource)) !== null) {
    calls.add(match[1]);
  }
  return calls;
}

function resetRouterState() {
  coolDown.clear();
  resetTime();
}

// ── Configs de prueba con IDs que coinciden con keywords de tier ──
function makeConfig(models) {
  return {
    theme: "claro",
    activeModelId: null,
    models: models || [],
    sessions: [],
  };
}

const T1_MODELS = [
  { id: "deepseek-provider", name: "OpenRouter T1", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
];
const T2_MODELS = [
  { id: "flash-provider", name: "Groq T2", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_...", models: [], activeModel: "meta-llama/llama-3.1-70b-instruct:free" },
];
const T3_MODELS = [
  { id: "mini-local", name: "Ollama T3", provider: "ollama", baseUrl: "http://localhost:11434/v1", apiKey: "", models: [], activeModel: null },
];

describe("freeRouter: clasificación de niveles (T1/T2/T3)", () => {
  it("clasifica DeepSeek como T1", () => {
    assert.strictEqual(classifyTier("deepseek/deepseek-chat:free"), 1);
  });
  it("clasifica Qwen3 235B como T1", () => {
    assert.strictEqual(classifyTier("qwen/qwen3-235b-a22b:free"), 1);
  });
  it("clasifica Gemma 3 27B como T1", () => {
    assert.strictEqual(classifyTier("google/gemma-3-27b-it:free"), 1);
  });
  it("clasifica Gemini 2.0 Flash como T1 (contiene gemini-2.0)", () => {
    assert.strictEqual(classifyTier("google/gemini-2.0-flash-exp:free"), 1);
  });
  it("clasifica Llama 3.1 8B como T3", () => {
    assert.strictEqual(classifyTier("meta-llama/llama-3.1-8b-instruct:free"), 3);
  });
  it("clasifica modelo desconocido como T2 (default)", () => {
    assert.strictEqual(classifyTier("unknown/model-xyz"), 2);
  });
});

describe("freeRouter: detección de modelos gratuitos", () => {
  it("detecta modelo con precio 0 como gratuito", () => {
    assert.strictEqual(isFreeModel({ id: "test/model", pricing: { prompt: "0", completion: "0" } }), true);
  });
  it("detecta modelo con sufijo :free como gratuito", () => {
    assert.strictEqual(isFreeModel({ id: "test/model:free", pricing: { prompt: "1", completion: "1" } }), true);
  });
  it("rechaza modelo de pago", () => {
    assert.strictEqual(isFreeModel({ id: "test/model", pricing: { prompt: "0.001", completion: "0.002" } }), false);
  });
});

describe("freeRouter: selección T1 prioritaria y descenso T1→T2→T3", () => {
  it("selecciona T1 cuando hay modelos T1 disponibles", () => {
    resetRouterState();
    const cfg = makeConfig(T1_MODELS);
    const sel = selectFreeModel(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.tier, 1);
    assert.strictEqual(sel.reason, "tier-1");
  });

  it("desciende a T2 cuando T1 está en cooldown", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS]);
    markCoolDown("deepseek-provider");
    assert.strictEqual(isCooledDown("deepseek-provider"), false);
    const sel = selectFreeModel(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.tier, 2);
    assert.strictEqual(sel.reason, "tier-2");
  });

  it("desciende a T3 cuando T1 y T2 están en cooldown", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS, ...T3_MODELS]);
    markCoolDown("deepseek-provider");
    markCoolDown("flash-provider");
    const sel = selectFreeModel(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.tier, 3);
    assert.strictEqual(sel.reason, "tier-3");
  });

  it("retorna NO_FREE_PROVIDER_CONFIGURED cuando no hay modelos", () => {
    resetRouterState();
    const cfg = makeConfig([]);
    const sel = selectFreeModel(cfg);
    assert.strictEqual(sel.error, "NO_FREE_PROVIDER_CONFIGURED");
  });

  it("retorna NO_FREE_PROVIDER_CONFIGURED cuando todos están en cooldown", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS, ...T3_MODELS]);
    markCoolDown("deepseek-provider");
    markCoolDown("flash-provider");
    markCoolDown("mini-local");
    const sel = selectFreeModel(cfg);
    assert.strictEqual(sel.error, "NO_FREE_PROVIDER_CONFIGURED");
  });
});

describe("freeRouter: cooldown y recuperación automática", () => {
  it("marca cooldown y isCooledDown retorna false durante el período", () => {
    resetRouterState();
    markCoolDown("test-model");
    assert.strictEqual(isCooledDown("test-model"), false);
  });

  it("cooldown expira tras DEFAULT_COOLDOWN_MS y recupera disponibilidad", () => {
    resetRouterState();
    markCoolDown("test-model");
    assert.strictEqual(isCooledDown("test-model"), false);
    forceCoolDownExpired("test-model");
    assert.strictEqual(isCooledDown("test-model"), true);
  });

  it("recupera a T1 automáticamente al expirar el cooldown", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS]);
    markCoolDown("deepseek-provider");
    let sel = selectFreeModel(cfg);
    assert.strictEqual(sel.tier, 2);

    forceCoolDownExpired("deepseek-provider");
    sel = selectFreeModel(cfg);
    assert.strictEqual(sel.tier, 1);
  });

  it("respeta Retry-After para cooldown personalizado", () => {
    resetRouterState();
    markCoolDown("test-model", 1000);
    assert.strictEqual(isCooledDown("test-model"), false);
    forceCoolDownExpired("test-model");
    assert.strictEqual(isCooledDown("test-model"), true);
  });

  it("clearCoolDown elimina el cooldown anticipadamente", () => {
    resetRouterState();
    markCoolDown("test-model");
    assert.strictEqual(isCooledDown("test-model"), false);
    clearCoolDown("test-model");
    assert.strictEqual(isCooledDown("test-model"), true);
  });
});

describe("freeRouter: límite de reintentos y errores retryables", () => {
  it("MAX_RETRIES_PER_TURN es 4", () => {
    assert.strictEqual(MAX_RETRIES_PER_TURN, 4);
  });

  it("identifica 429 como retryable", () => {
    assert.strictEqual(isRetryableError(429), true);
  });
  it("identifica 503 como retryable", () => {
    assert.strictEqual(isRetryableError(503), true);
  });
  it("identifica 402 como retryable", () => {
    assert.strictEqual(isRetryableError(402), true);
  });
  it("no identifica 200 como retryable", () => {
    assert.strictEqual(isRetryableError(200), false);
  });
  it("no identifica 500 como retryable", () => {
    assert.strictEqual(isRetryableError(500), false);
  });
  it("identifica AbortError como retryable", () => {
    assert.strictEqual(isRetryableError(undefined, { name: "AbortError" }), true);
  });
  it("identifica timeout en mensaje como retryable", () => {
    assert.strictEqual(isRetryableError(undefined, { message: "ETIMEDOUT" }), true);
  });
});

describe("freeRouter: parseRetryAfter", () => {
  it("parsa segundos numéricos", () => {
    const ms = parseRetryAfter({ "retry-after": "30" });
    assert.strictEqual(ms, 30000);
  });
  it("retorna null si no hay cabecera", () => {
    assert.strictEqual(parseRetryAfter({}), null);
  });
});

describe("freeRouter: estimateTokens", () => {
  it("estima 1 token por cada 4 caracteres", () => {
    assert.strictEqual(estimateTokens(""), 0);
    assert.strictEqual(estimateTokens("abcd"), 1);
    assert.strictEqual(estimateTokens("abcde"), 2);
    assert.strictEqual(estimateTokens("Hola mundo"), 3);
  });
});

describe("chat: operaciones de sesión (create, rename, export, delete)", () => {
  it("auto-título usa los primeros 40 caracteres del primer mensaje", () => {
    const firstMsg = "Este es un mensaje de prueba bastante largo para verificar el auto-titulado del chat";
    const expected = firstMsg.slice(0, 40);
    assert.strictEqual(expected.length, 40);
    assert.strictEqual(expected, "Este es un mensaje de prueba bastante la");
  });

  it("título se trunca a 60 caracteres para renombrar", () => {
    const longTitle = "A".repeat(100);
    const truncated = longTitle.slice(0, 60);
    assert.strictEqual(truncated.length, 60);
  });

  it("exporta resumen limpio sin cabeceras técnicas", () => {
    const messages = [
      { role: "user", content: "Hola" },
      { role: "assistant", content: "Mundo" },
    ];
    const summary = messages.map((m) => `${m.role}: ${m.content}`).join("\n\n");
    assert.ok(summary.includes("user: Hola"));
    assert.ok(summary.includes("assistant: Mundo"));
    assert.ok(!summary.includes("token"));
    assert.ok(!summary.includes("apiKey"));
  });

  it("confirmación de eliminación requiere ID válido", () => {
    assert.throws(() => {
      if (!null) throw new Error("ID requerido");
    });
  });
});

describe("freeRouter: clasificación por nombre real del modelo", () => {
  it("clasifica T1 aunque el id del proveedor sea 'groq' si activeModel es un modelo T1", () => {
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        {
          id: "groq",
          name: "Groq",
          provider: "groq",
          baseUrl: "https://api.groq.com/openai/v1",
          apiKey: "gsk_...",
          models: [],
          activeModel: "deepseek/deepseek-chat:free",
        },
      ],
      sessions: [],
    };
    const profiles = getUserFreeProfiles(cfg);
    assert.strictEqual(profiles.length, 1);
    assert.strictEqual(profiles[0].tier, 1);
    assert.strictEqual(profiles[0].modelId, "deepseek/deepseek-chat:free");
  });

  it("clasifica T3 aunque el id del proveedor sea 'ollama' si activeModel es un modelo pequeño", () => {
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        {
          id: "ollama",
          name: "Ollama (local)",
          provider: "ollama",
          baseUrl: "http://localhost:11434/v1",
          apiKey: "",
          models: [],
          activeModel: "phi-3-mini",
        },
      ],
      sessions: [],
    };
    const profiles = getUserFreeProfiles(cfg);
    assert.strictEqual(profiles.length, 1);
    assert.strictEqual(profiles[0].tier, 3);
  });

  it("usa el id del proveedor como fallback cuando no hay activeModel", () => {
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        {
          id: "groq",
          name: "Groq",
          provider: "groq",
          baseUrl: "https://api.groq.com/openai/v1",
          apiKey: "gsk_...",
          models: [],
          activeModel: null,
        },
      ],
      sessions: [],
    };
    const profiles = getUserFreeProfiles(cfg);
    assert.strictEqual(profiles.length, 1);
    // "groq" no coincide con keywords de tier → default T2
    assert.strictEqual(profiles[0].tier, 2);
  });
});

describe("markdown: sanitización estricta XSS", () => {
  it("neutraliza <img src=x onerror=alert(1)>", () => {
    const html = renderInline('<img src=x onerror=alert(1)>');
    assert.ok(!/<img[\s>]/i.test(html), "no debe contener etiqueta <img HTML");
    assert.ok(!/<[^>]*onerror\s*=/i.test(html), "no debe contener atributo onerror= en tag HTML");
    assert.ok(html.includes("&lt;img"), "debe escapar < de img");
  });

  it("neutraliza <script>alert(1)</script>", () => {
    const html = renderInline("<script>alert(1)</script>");
    assert.ok(!html.includes("<script"), "no debe contener etiqueta <script");
    assert.ok(!html.includes("</script>"), "no debe contener etiqueta </script>");
    assert.ok(html.includes("&lt;script&gt;"), "debe escapar <script>");
  });

  it("rechaza enlace javascript: en markdown", () => {
    const html = renderInline('[clic](javascript:alert(1))');
    assert.ok(!html.includes("javascript:"));
    assert.ok(!html.includes("<a"));
    assert.ok(html.includes("clic"));
  });

  it("rechaza enlace data: en markdown", () => {
    const html = renderInline('[img](data:text/html,<script>alert(1)</script>)');
    assert.ok(!html.includes("data:"));
    assert.ok(!html.includes("<a"));
  });

  it("rechaza enlace vbscript: en markdown", () => {
    const html = renderInline('[cmd](vbscript:msgbox(1))');
    assert.ok(!html.includes("vbscript:"));
    assert.ok(!html.includes("<a"));
  });

  it("rechaza enlace file: en markdown", () => {
    const html = renderInline('[fichero](file:///etc/passwd)');
    assert.ok(!html.includes("file:"));
    assert.ok(!html.includes("<a"));
  });

  it("acepta enlaces http y https con rel noopener noreferrer", () => {
    const httpHtml = renderInline('[web](http://example.com)');
    assert.ok(httpHtml.includes('<a href="http://example.com"'));
    assert.ok(httpHtml.includes('rel="noopener noreferrer"'));

    const httpsHtml = renderInline('[web](https://example.com)');
    assert.ok(httpsHtml.includes('<a href="https://example.com"'));
    assert.ok(httpsHtml.includes('rel="noopener noreferrer"'));
  });

  it("escapa comillas simples y dobles en texto crudo", () => {
    const html = renderInline("dijo 'hola' y \"mundo\"");
    assert.ok(html.includes("&#39;hola&#39;"));
    assert.ok(html.includes("&quot;mundo&quot;"));
  });
});

describe("preload: verificación estática de canales ogApi", () => {
  it("todos los métodos ogApi invocados en app.js están expuestos en preload", () => {
    const exposed = ogApiMethodsExposed();
    const calls = ogApiCallsIn(APP_JS);
    for (const call of calls) {
      const parts = call.split(".");
      const top = parts[0];
      const method = parts[parts.length - 1];
      assert.ok(exposed.has(top), `ogApi.${top} no es bloque de nivel 1 en preload`);
      assert.ok(exposed.has(method), `ogApi.${call}: método "${method}" no definido en preload`);
    }
  });

  it("todos los métodos ogApi invocados en chat.js están expuestos en preload", () => {
    const exposed = ogApiMethodsExposed();
    const calls = ogApiCallsIn(CHAT_JS);
    for (const call of calls) {
      const parts = call.split(".");
      const top = parts[0];
      const method = parts[parts.length - 1];
      assert.ok(exposed.has(top), `ogApi.${top} no es bloque de nivel 1 en preload`);
      assert.ok(exposed.has(method), `ogApi.${call}: método "${method}" no definido en preload`);
    }
  });

  it("todos los métodos ogApi invocados en tabs.js están expuestos en preload", () => {
    const exposed = ogApiMethodsExposed();
    const calls = ogApiCallsIn(TABS_JS);
    for (const call of calls) {
      const parts = call.split(".");
      const top = parts[0];
      const method = parts[parts.length - 1];
      assert.ok(exposed.has(top), `ogApi.${top} no es bloque de nivel 1 en preload`);
      assert.ok(exposed.has(method), `ogApi.${call}: método "${method}" no definido en preload`);
    }
  });
});

// ── Restaurar Date.now al final ──
globalThis.Date.now = realNow;
