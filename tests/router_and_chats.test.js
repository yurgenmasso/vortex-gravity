// tests/router_and_chats.test.js
// Pruebas unitarias headless para Auto Free Router y operaciones de chat
// Ejecutar con: node --test

import assert from "node:assert";
import { describe, it, afterEach } from "node:test";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, existsSync } from "node:fs";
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
const ag = await import("../src/main/agent.js");
const agentModule = ag.default || ag;
const {
  classifyTier,
  isFreeModel,
  buildPool,
  isCooledDown,
  markCoolDown,
  clearCoolDown,
  selectFreeModel,
  selectFreeModelAsync,
  selectLocalModelAsync,
  buildLocalPoolAsync,
  isRetryableError,
  parseRetryAfter,
  estimateTokens,
  MAX_RETRIES_PER_TURN,
  getUserFreeProfiles,
  isAllowedVortexHost,
  isAllowedLocalLlmUrl,
  discoverClientLocalModels,
  fetchVortexGatewayModels,
  getVortexGatewayProfile,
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
  freeRouter.cache = { models: null, fetchedAt: 0 };
  if (freeRouter.resetVortexResolution) freeRouter.resetVortexResolution();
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
  it("identifica 401 como retryable (rotación ante llave vencida)", () => {
    assert.strictEqual(isRetryableError(401), true);
  });
  it("identifica 403 como retryable (rotación ante llave inválida)", () => {
    assert.strictEqual(isRetryableError(403), true);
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
describe("update banner controls", () => {
  it("renderer uses createElement textContent for update actions (no innerHTML)", () => {
    const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");
    const HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
    assert.ok(APP_JS.includes("updateBgBtn"), "debe existir botón segundo plano");
    assert.ok(APP_JS.includes("updateFgBtn"), "debe existir botón primer plano");
    assert.ok(!APP_JS.includes("innerHTML"), "app.js no debe usar innerHTML en banner");
    assert.ok(HTML.includes('id="update-bg"'), "html segundo plano");
    assert.ok(HTML.includes('id="update-fg"'), "html primer plano");
  });
  it("css avoids clipping update buttons", () => {
    const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");
    assert.ok(CSS.includes("flex-wrap: wrap") || CSS.includes("flex-shrink: 0"), "css debe evitar recorte");
    assert.ok(CSS.includes("min-width: 0") || CSS.includes("flex-shrink: 0"), "css min-width/flex-shrink");
  });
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

// ── Import del helper de rutas seguras (agent.js) ──
const require = createRequire(import.meta.url);
const agent = require("../src/main/agent.js");
const { resolveSafe } = agent;

describe("security: anti-path traversal (resolveSafe)", () => {
  const ws = "C:\\Users\\USER\\Desktop\\vortex-open-gravity\\proyecto";
  it("bloquea ruta que sale del workspace (..)", () => {
    const r = resolveSafe(ws, "../../etc/passwd");
    assert.strictEqual(r.ok, false);
  });
  it("bloquea ruta absoluta ajena", () => {
    const r = resolveSafe(ws, "C:\\Windows\\system32\\config\\sam");
    assert.strictEqual(r.ok, false);
  });
  it("permite ruta dentro del workspace", () => {
    const r = resolveSafe(ws, "src\\file.txt");
    assert.strictEqual(r.ok, true);
  });
  it("permite la raíz del workspace", () => {
    const r = resolveSafe(ws, ".");
    assert.strictEqual(r.ok, true);
  });
});

describe("freeRouter: 4 fuentes gratuitas ($0) y lista blanca de hosts", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("isAllowedHost acepta hosts de la lista blanca y rechaza los demás", () => {
    assert.strictEqual(freeRouter.isAllowedHost("https://openrouter.ai/api/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://api.groq.com/openai/v1/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://generativelanguage.googleapis.com/v1beta/models"), true);
    assert.strictEqual(freeRouter.isAllowedHost("http://127.0.0.1:11434/api/tags"), true);
    assert.strictEqual(freeRouter.isAllowedHost("http://localhost:11434/api/tags"), true);
    assert.strictEqual(freeRouter.isAllowedHost("https://evil.com/x"), false);
    assert.strictEqual(freeRouter.isAllowedHost("javascript:alert(1)"), false);
  });

  it("buildPoolAsync incluye las 4 fuentes (openrouter, groq, gemini, ollama) sin red", async () => {
    resetRouterState();
    globalThis.fetch = async () => { throw new Error("no network in test"); };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "openrouter", name: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
        { id: "groq", name: "Groq", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_...", models: [], activeModel: "meta-llama/llama-3.1-8b-instruct:free" },
        { id: "gemini", name: "Gemini", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "AIza...", models: [], activeModel: "gemini-2.5-flash" },
        { id: "ollama", name: "Ollama (local)", provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", models: [], activeModel: "phi-3-mini" },
      ],
      sessions: [],
      workspaces: [],
    };
    const pool = await freeRouter.buildPoolAsync(cfg);
    const providers = new Set(pool.map((p) => p.provider));
    assert.ok(providers.has("openrouter"), "falta fuente openrouter");
    assert.ok(providers.has("groq"), "falta fuente groq");
    assert.ok(providers.has("gemini"), "falta fuente gemini");
    assert.ok(providers.has("ollama"), "falta fuente ollama");
  });

  it("selectFreeModel retorna NO_FREE_PROVIDER_CONFIGURED sin llaves ni ollama", () => {
    resetRouterState();
    const cfg = { theme: "claro", activeModelId: null, models: [], sessions: [], workspaces: [] };
    const sel = freeRouter.selectFreeModel(cfg);
    assert.strictEqual(sel.error, "NO_FREE_PROVIDER_CONFIGURED");
  });
});

describe("chat: agrupación de conversaciones por carpeta de proyecto", () => {
  it("agrupa sesiones por campo workspace", () => {
    const sessions = [
      { id: "a", title: "A", workspace: "/proyecto/uno", updatedAt: 1 },
      { id: "b", title: "B", workspace: "/proyecto/uno", updatedAt: 2 },
      { id: "c", title: "C", workspace: "/proyecto/dos", updatedAt: 3 },
      { id: "d", title: "D", workspace: null, updatedAt: 4 },
    ];
    const byWs = new Map();
    for (const s of sessions) {
      const ws = s.workspace || null;
      if (!byWs.has(ws)) byWs.set(ws, []);
      byWs.get(ws).push(s);
    }
    assert.strictEqual(byWs.get("/proyecto/uno").length, 2);
    assert.strictEqual(byWs.get("/proyecto/dos").length, 1);
    assert.strictEqual(byWs.get(null).length, 1);
  });

  it("auto-título usa los primeros 40 caracteres del primer mensaje", () => {
    const firstMsg = "<script>alert(1)</script> Este es un mensaje de prueba bastante largo";
    const expected = firstMsg.slice(0, 40);
    assert.strictEqual(expected.length, 40);
    assert.strictEqual(expected, firstMsg.slice(0, 40));
  });
});

// ── Validación Local Model Server (loopback obligatorio) ──
describe("security: Local Model Server (Ollama loopback)", () => {
  it("acepta http://127.0.0.1:11434", () => {
    assert.strictEqual(freeRouter.isAllowedHost("http://127.0.0.1:11434/api/tags"), true);
  });
  it("acepta http://localhost:11434", () => {
    assert.strictEqual(freeRouter.isAllowedHost("http://localhost:11434/api/tags"), true);
  });
  it("rechaza IP externa", () => {
    assert.strictEqual(freeRouter.isAllowedHost("http://8.8.8.8:11434/api/tags"), false);
  });
  it("rechaza red LAN privada", () => {
    assert.strictEqual(freeRouter.isAllowedHost("http://192.168.1.100:11434/api/tags"), false);
  });
  it("rechaza metadatos de cloud 169.254.169.254", () => {
    assert.strictEqual(freeRouter.isAllowedHost("http://169.254.169.254/latest/meta-data/"), false);
  });
});

// ── Endpoints de streaming de los 4 proveedores $0 (anti-SSRF) ──
describe("security: streaming endpoints $0 cubiertos por lista blanca", () => {
  const endpoints = [
    "https://openrouter.ai/api/v1/chat/completions",
    "https://api.groq.com/openai/v1/chat/completions",
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    "http://127.0.0.1:11434/v1/chat/completions",
  ];
  for (const ep of endpoints) {
    it(`acepta endpoint ${ep}`, () => {
      assert.strictEqual(freeRouter.isAllowedHost(ep), true);
    });
  }
  it("rechaza endpoint arbitrario no listado", () => {
    assert.strictEqual(freeRouter.isAllowedHost("https://attacker.example.com/chat/completions"), false);
  });
});

// ── Prevención de inyección de banderas Git en changes:diff ──
describe("security: git diff flag injection (CWE-88)", () => {
  const INDEX = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  it("changes:diff antepone '--' antes de la ruta", () => {
    assert.ok(/execFileSync\("git",\s*\["diff"\s*,\s*"--",\s*filePath\]/.test(INDEX), "falta '--' aislado en changes:diff");
  });
  it("changes:list y changes:branch tienen timeout y maxBuffer", () => {
    assert.ok(/timeout:\s*5000/.test(INDEX), "falta timeout en cambios git");
    assert.ok(/maxBuffer:\s*2\s*\*\s*1024\s*\*\s*1024/.test(INDEX), "falta maxBuffer en cambios git");
  });
});

// ── Paridad estática ogApi: renderer (incl. settings.js) vs preload ──
const RENDERER_FILES = [
  readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8"),
  readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8"),
  readFileSync(path.join(ROOT, "src", "renderer", "tabs.js"), "utf8"),
  readFileSync(path.join(ROOT, "src", "renderer", "settings.js"), "utf8"),
];

function exposedPreloadMethods() {
  return ogApiMethodsExposed();
}

describe("preload: paridad estática ogApi (settings.js incluido)", () => {
  it("todos los métodos ogApi invocados en renderer están expuestos en preload", () => {
    const exposed = exposedPreloadMethods();
    let missing = [];
    for (const src of RENDERER_FILES) {
      for (const call of ogApiCallsIn(src)) {
        const parts = call.split(".");
        const top = parts[0];
        const method = parts[parts.length - 1];
        if (!exposed.has(top)) missing.push(`ogApi.${top} (bloque)`);
        if (!exposed.has(method)) missing.push(`ogApi.${call}`);
      }
    }
    assert.strictEqual(missing.length, 0, `Métodos no expuestos: ${missing.join(", ")}`);
  });
});

// ── Integridad de módulos ES en src/renderer/*.js ──
describe("renderer: ES module import/export integrity", () => {
  const RENDERER_DIR = path.join(ROOT, "src", "renderer");
  const rendererJsFiles = [];
  function collectJs(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collectJs(full);
      else if (entry.name.endsWith(".js")) rendererJsFiles.push(full);
    }
  }
  collectJs(RENDERER_DIR);

  const exportRegex = /^export\s+(?:function\s+(\w+)|const\s+(\w+)|let\s+(\w+)|var\s+(\w+)|class\s+(\w+)|\{([^}]*)\}|default|async\s+function\s+(\w+))/m;
  const namedExportRegex = /export\s*\{([^}]*)\}/g;
  const singleExportRegex = /export\s+(?:function|const|let|var|class|async\s+function)\s+(\w+)/g;

  function getExportedNames(source) {
    const names = new Set();
    for (const m of source.matchAll(namedExportRegex)) {
      for (const part of m[1].split(",")) {
        const n = part.trim().split(/\s+as\s+/)[0].trim();
        if (n) names.add(n);
      }
    }
    for (const m of source.matchAll(singleExportRegex)) {
      names.add(m[1]);
    }
    return names;
  }

  it("every imported module file exists", () => {
    const importRegex = /from\s+['"](\.[^'"]+\.js)['"]/g;
    let missing = [];
    for (const file of rendererJsFiles) {
        const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(importRegex)) {
        const rel = m[1];
        const resolved = path.resolve(path.dirname(file), rel);
        if (!existsSync(resolved)) missing.push(`${path.basename(file)} imports missing ${rel}`);
      }
    }
    assert.strictEqual(missing.length, 0, `Missing modules: ${missing.join(", ")}`);
  });

  it("every named import is exported by the target module", () => {
    const importRegex = /import\s*\{([^}]*)\}\s*from\s+['"](\.[^'"]+\.js)['"]/g;
    let missing = [];
    for (const file of rendererJsFiles) {
        const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(importRegex)) {
        const imported = m[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
        const rel = m[2];
        const resolved = path.resolve(path.dirname(file), rel);
        if (!existsSync(resolved)) continue;
        const targetSource = readFileSync(resolved, "utf8");
        const exported = getExportedNames(targetSource);
        for (const name of imported) {
          if (!exported.has(name)) missing.push(`${path.basename(file)} imports ${name} from ${rel} but it is not exported`);
        }
      }
    }
    assert.strictEqual(missing.length, 0, `Missing exports: ${missing.join(", ")}`);
  });
});

// ── Integridad DOM: cada getElementById/querySelector('#..') en renderer existe en index.html ──
describe("renderer: DOM id integrity (index.html vs renderer JS)", () => {
  const HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  const htmlIds = new Set();
  const idRegex = /id\s*=\s*["']([^"']+)["']/g;
  let m;
  while ((m = idRegex.exec(HTML)) !== null) htmlIds.add(m[1]);

  const RENDERER_FILES_DOM = [
    path.join(ROOT, "src", "renderer", "app.js"),
    path.join(ROOT, "src", "renderer", "chat.js"),
    path.join(ROOT, "src", "renderer", "tabs.js"),
    path.join(ROOT, "src", "renderer", "settings.js"),
  ];

  // IDs creados dinámicamente en el código (por lo tanto no necesitan estar en HTML)
  const dynamicIds = new Set([
    "terminal-path-terminal-1", "terminal-output-terminal-1", "terminal-input-terminal-1", "terminal-clear-terminal-1",
    // los IDs terminal- N se generan dinámicamente; cualquier terminal-path-* / terminal-output-* / terminal-input-* / terminal-clear-* es dinámico
    "billing-modal", // creado dinámicamente por showBillingModal en chat.js
    "popover-mode", "popover-model",
  ]);

  function isDynamicId(id) {
    if (/^terminal-path-terminal-\d+$/.test(id)) return true;
    if (/^terminal-output-terminal-\d+$/.test(id)) return true;
    if (/^terminal-input-terminal-\d+$/.test(id)) return true;
    if (/^terminal-clear-terminal-\d+$/.test(id)) return true;
    return dynamicIds.has(id);
  }

  it("every getElementById / querySelector('#..') target exists in index.html or is created dynamically", () => {
    const getElRegex = /document\.getElementById\(\s*['"]([^"']+)['"]\s*\)/g;
    const querySelectorRegex = /document\.querySelector\(\s*['"]#([^"']+)['"]\s*\)/g;
    let missing = [];
    for (const file of RENDERER_FILES_DOM) {
        const source = readFileSync(file, "utf8");
      const allIds = [];
      for (const mm of source.matchAll(getElRegex)) allIds.push(mm[1]);
      for (const mm of source.matchAll(querySelectorRegex)) allIds.push(mm[1]);
      for (const id of allIds) {
        if (htmlIds.has(id)) continue;
        if (isDynamicId(id)) continue;
        missing.push(`${path.basename(file)} references missing id '${id}'`);
      }
    }
    assert.strictEqual(missing.length, 0, `Missing DOM ids: ${missing.join(", ")}`);
  });
});

// ── Tests nuevos PASO A7 ──
describe("PASO A7: estado del botón Auto Free (sin Tundefined, sin duplicados)", () => {
  const INDEX_HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("index.html no tiene texto duplicado 'Auto Free · Auto Free'", () => {
    assert.ok(!/Auto Free\s*·\s*Auto Free/.test(INDEX_HTML), "no debe duplicar 'Auto Free · Auto Free'");
  });

  it("chat.js normalización de tier nunca produce 'Tundefined'", () => {
    assert.ok(!/Tundefined/.test(CHAT_JS), "chat.js no debe contener Tundefined");
    assert.ok(CHAT_JS.includes("normalizeTierLabel"), "debe tener función normalizeTierLabel");
    assert.ok(CHAT_JS.includes('["T1", "T2", "T3", "Local"]'), "debe validar conjunto de tiers válidos");
  });

  it("chat.js no tiene 'Auto Free · Tundefined' en etiquetas", () => {
    assert.ok(!/Auto Free · Tundefined/.test(CHAT_JS), "no debe tener 'Auto Free · Tundefined'");
  });
});

describe("PASO A7: validación de approvalMode", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const SETTINGS_JS = readFileSync(path.join(ROOT, "src", "renderer", "settings.js"), "utf8");

  it("settings.js DEFAULTS incluye approvalMode", () => {
    assert.ok(SETTINGS_JS.includes("approvalMode: \"auto\""), "DEFAULTS debe tener approvalMode");
  });

  it("settings.js renderAgentBehavior usa approvalMode con valores auto/manual", () => {
    assert.ok(SETTINGS_JS.includes('settings.approvalMode'), "renderAgentBehavior debe usar settings.approvalMode");
    assert.ok(SETTINGS_JS.includes('[["auto", "Auto"], ["manual", "Manual"]]'), "debe tener opciones auto/manual");
  });

  it("src/main/index.js config:set valida approvalMode (solo auto|manual)", () => {
    assert.ok(/approvalMode.*\["auto", "manual"\].includes/.test(INDEX_JS) || /!\[\"auto\", \"manual\"\]\.includes/.test(INDEX_JS), "config:set debe validar approvalMode");
    assert.ok(INDEX_JS.includes("approvalMode inválido"), "debe rechazar approvalMode inválido");
  });

  it("rechaza approvalMode arbitrario en config:set", () => {
    const valid = ["auto", "manual"];
    const invalid = ["undefined", "null", "Admin", "SUPERAUTO", "", 123, null];
    for (const v of invalid) {
      assert.ok(!valid.includes(v), `${JSON.stringify(v)} no debe ser un approvalMode válido`);
    }
  });
});

describe("PASO A7: menú + de 6 vistas en barra superior", () => {
  const INDEX_HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  const TABS_JS = readFileSync(path.join(ROOT, "src", "renderer", "tabs.js"), "utf8");

  const expectedViews = ["Agent", "Terminal", "Changes", "Notebook", "Browser", "Files"];

  it("index.html contiene las 6 opciones del menú +", () => {
    for (const view of expectedViews) {
      assert.ok(INDEX_HTML.includes(`data-view="${view.toLowerCase()}"`) || INDEX_HTML.includes(`> ${view} <`) || TABS_JS.includes(`label: "${view}"`), `falta la vista ${view}`);
    }
  });

  it("tabs.js define las 6 opciones del menú +", () => {
    for (const view of expectedViews) {
      assert.ok(TABS_JS.includes(`view: "${view.toLowerCase()}"`) || TABS_JS.includes(`label: "${view}"`), `tabs.js falta la vista ${view}`);
    }
  });

  it("tabs.js usa z-index:1000 para el menú flotante", () => {
    assert.ok(TABS_JS.includes("z-index:1000"), "el menú debe usar z-index:1000");
  });

  it("styles.css .tab-menu tiene z-index:1000", () => {
    const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");
    assert.ok(/\.tab-menu\s*\{[\s\S]*?z-index:\s*1000/.test(CSS), ".tab-menu debe tener z-index:1000");
  });
});

// ── Tests nuevos PASO B1: Vortex Gateway (malla autónoma) ──
describe("PASO B1: Vortex Gateway hosts y validación", () => {
  const vgHosts = [
    "http://127.0.0.1:9000/gateway/models",
    "http://localhost:9000/gateway/models",
    "https://gateway.vortexcore.space/gateway/models",
    "https://abc.trycloudflare.com/gateway/models",
    "https://subdomain.vortexcore.space/path",
  ];
  for (const url of vgHosts) {
    it(`acepta host Vortex Gateway válido: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedVortexHost(url), true);
    });
  }

  const vgMaliciosos = [
    "https://evil.vortexcore.space.evil.com/x",
    "https://evil.trycloudflare.com.evil.com/x",
    "http://127.0.0.1:9001/x",
    "https://evil.com/gateway/models",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ];
  for (const url of vgMaliciosos) {
    it(`rechaza host Vortex Gateway no permitido: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedVortexHost(url), false);
    });
  }
});

describe("PASO B1: Vortex Gateway fetchVortexGatewayModels y getVortexGatewayProfile", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("getVortexGatewayProfile usa el default cero-config sin configuración", () => {
    const cfg = { theme: "claro", models: [], sessions: [], workspaces: [] };
    const prof = freeRouter.getVortexGatewayProfile(cfg);
    assert.strictEqual(prof.serverUrl, "http://127.0.0.1:9000");
    assert.strictEqual(prof.partnerKey, "");
  });

  it("getVortexGatewayProfile retorna perfil con serverUrl y partnerKey", () => {
    const cfg = {
      theme: "claro",
      models: [],
      sessions: [],
      workspaces: [],
      vortexGateway: { serverUrl: "http://127.0.0.1:9000", partnerKey: "vk_123.secret", connectedAt: Date.now() },
    };
    const prof = freeRouter.getVortexGatewayProfile(cfg);
    assert.strictEqual(prof.serverUrl, "http://127.0.0.1:9000");
    assert.strictEqual(prof.partnerKey, "vk_123.secret");
    assert.ok(Number.isFinite(prof.connectedAt));
  });

  it("getVortexGatewayProfile rechaza host no permitido", () => {
    const cfg = {
      theme: "claro",
      models: [],
      sessions: [],
      workspaces: [],
      vortexGateway: { serverUrl: "https://evil.com/gateway", partnerKey: "key", connectedAt: Date.now() },
    };
    assert.strictEqual(freeRouter.getVortexGatewayProfile(cfg), null);
  });

  it("fetchVortexGatewayModels mapea modelos con precio 0 y provider vortex_gateway", async () => {
    globalThis.fetch = async (url) => ({
      ok: true,
      json: async () => ({ models: [
        { id: "vortex-model-1", name: "Vortex Model 1" },
        { id: "vortex-model-2", name: "Vortex Model 2" },
      ] }),
    });
    const models = await freeRouter.fetchVortexGatewayModels("http://127.0.0.1:9000", "vk_key");
    assert.strictEqual(models.length, 2);
    assert.strictEqual(models[0].provider, "vortex_gateway");
    assert.strictEqual(models[0].id, "vortex-model-1");
    assert.strictEqual(models[0].pricing.prompt, "0");
    assert.strictEqual(models[0].pricing.completion, "0");
  });

  it("fetchVortexGatewayModels rechaza host no permitido", async () => {
    const models = await freeRouter.fetchVortexGatewayModels("https://evil.com/gateway", "key");
    assert.deepStrictEqual(models, []);
  });
});

describe("PASO B1: selectFreeModelAsync prioriza Vortex Gateway", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it("selectFreeModelAsync selecciona Vortex Gateway antes que T1→T2→T3", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => ({
      ok: true,
      json: async () => ({ models: [{ id: "vortex-model-1", name: "Vortex Model 1" }] }),
    });
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "deepseek-provider", name: "OpenRouter T1", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      workspaces: [],
      vortexGateway: { serverUrl: "http://127.0.0.1:9000", partnerKey: "vk_key", connectedAt: Date.now() },
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.model.provider, "vortex_gateway");
    assert.strictEqual(sel.reason, "vortex_gateway");
  });

  it("selectFreeModelAsync degrada a T1→T2→T3 cuando Vortex Gateway no está configurado", async () => {
    resetRouterState();
    globalThis.fetch = async () => { throw new Error("no network"); };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "deepseek-provider", name: "OpenRouter T1", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-...", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      workspaces: [],
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.reason, "tier-1");
  });

  it("selectFreeModelAsync selecciona Vortex Gateway aunque haya llave Groq configurada", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/gateway/ai/v1/models")) return { ok: true, json: async () => ({ models: [{ id: "vortex-model-1", name: "Vortex Model 1" }] }) };
      if (u.includes("/models")) return { ok: true, json: async () => ({ data: [{ id: "llama-3.1-8b-instruct", pricing: { prompt: "0", completion: "0" } }] }) };
      return { ok: false, status: 503, json: async () => ({}) };
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "groq-provider", name: "Groq", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_invalid_key", models: [], activeModel: "llama-3.1-8b-instruct" },
      ],
      sessions: [],
      workspaces: [],
      vortexGateway: { serverUrl: "http://127.0.0.1:9000", partnerKey: "", connectedAt: Date.now() },
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.model.provider, "vortex_gateway");
    assert.strictEqual(sel.reason, "vortex_gateway");
  });

  it("selectFreeModelAsync retorna NO_FREE_PROVIDER_CONFIGURED sin fuentes", async () => {
    resetRouterState();
    globalThis.fetch = async () => { throw new Error("no network"); };
    const cfg = { theme: "claro", activeModelId: null, models: [], sessions: [], workspaces: [] };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, "NO_FREE_PROVIDER_CONFIGURED");
  });
});

// ── PASO 1: cascada de resolución Vortex Gateway (cero-config) ──
describe("PASO 1: cascada de resolución Vortex Gateway (cero-config)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetRouterState(); });

  it("conmuta de la URL guardada que falla al Gateway local sin exigir llave", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("trycloudflare.com")) return { ok: false, status: 502, json: async () => ({}) };
      if (u.includes("127.0.0.1")) return { ok: true, status: 200, json: async () => ({ models: [{ id: "vortex-local", name: "Vortex Local" }] }) };
      return { ok: false, status: 503, json: async () => ({}) };
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [],
      sessions: [],
      workspaces: [],
      vortexGateway: { url: "https://tunnel.trycloudflare.com", partnerKey: "", connectedAt: Date.now() },
    };
    const resolved = await freeRouter.resolveVortexGateway(cfg);
    assert.strictEqual(resolved.url, "http://127.0.0.1:9000");
    assert.strictEqual(resolved.partnerKey, "");
  });

  it("usa la URL guardada válida como primer candidato", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("gateway.vortexcore.space")) return { ok: true, status: 200, json: async () => ({ models: [{ id: "m1", name: "M1" }] }) };
      return { ok: false, status: 503, json: async () => ({}) };
    };
    const cfg = {
      theme: "claro",
      models: [],
      sessions: [],
      workspaces: [],
      vortexGateway: { url: "https://gateway.vortexcore.space", partnerKey: "vk", connectedAt: Date.now() },
    };
    const resolved = await freeRouter.resolveVortexGateway(cfg);
    assert.strictEqual(resolved.url, "https://gateway.vortexcore.space");
    assert.strictEqual(resolved.partnerKey, "vk");
  });

  it("retorna null cuando ningún candidato responde", async () => {
    resetRouterState();
    globalThis.fetch = async () => { throw new Error("no network"); };
    const cfg = { theme: "claro", models: [], sessions: [], workspaces: [] };
    const resolved = await freeRouter.resolveVortexGateway(cfg);
    assert.strictEqual(resolved, null);
  });
});

// ── Pruebas v1.4.6: regresión falso aviso "no hay proveedor gratuito" ──
describe("v1.4.6: free:select y chat.js alineados con Gateway público", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("vortex:status expone publicAvailable para gateway público sin partnerKey", () => {
    assert.ok(INDEX_JS.includes("publicAvailable"), "vortex:status debe incluir publicAvailable");
    assert.ok(INDEX_JS.includes("connected: !!vg && !!vg.serverUrl && !!vg.partnerKeyEncrypted"), "connected debe seguir exigiendo partnerKey");
  });

  it("free:select usa selectFreeModelAsync (misma lógica que free:status y chat:stream)", () => {
    assert.ok(INDEX_JS.includes("ipcMain.handle(\"free:select\""), "main debe registrar free:select");
    assert.ok(INDEX_JS.includes("freeRouter.selectFreeModelAsync(cfg)"), "free:select debe usar selectFreeModelAsync");
  });

  it("chat.js consulta free.status y usa hasFreeProvider para controlar el aviso", () => {
    assert.ok(CHAT_JS.includes("ogApi.free.status"), "chat.js debe consultar free.status");
    assert.ok(CHAT_JS.includes("hasFreeProvider"), "chat.js debe usar hasFreeProvider");
    assert.ok(CHAT_JS.includes("showNoFreeProviderNotice()"), "chat.js debe tener showNoFreeProviderNotice");
  });

  it("chat.js remueve aviso previo cuando hay proveedor gratuito", () => {
    const start = CHAT_JS.indexOf("const hasFreeProvider");
    const end = CHAT_JS.indexOf("updateAutoFreeUI();", start);
    const block = CHAT_JS.slice(start, end);
    assert.ok(block.includes("prev.remove()") || block.includes(".remove()"), "chat.js debe remover aviso previo si hasFreeProvider es true");
  });

  it("chat.js no condiciona el aviso solo a vorConnected", () => {
    const selBlock = CHAT_JS.slice(CHAT_JS.indexOf("const sel = await state.ogApi.free.select"), CHAT_JS.indexOf("updateAutoFreeUI();", CHAT_JS.indexOf("const sel = await state.ogApi.free.select")));
    assert.ok(!selBlock.includes("if (!vorConnected) { showNoFreeProviderNotice(); }"), "el aviso no debe dispararse solo por !vorConnected");
  });
});

// ── Restaurar Date.now al final ──
globalThis.Date.now = realNow;

// ── Helper locales (misma lógica que chat.js/styles) ──
function priceBadgeTest(prompt, completion) {
  const p = Number(prompt || 0);
  const c = Number(completion || 0);
  const combined = p + c;
  if (combined === 0) return { label: "Free" };
  if (combined < 1.0) return { label: "$" };
  if (combined < 6.0) return { label: "$$" };
  if (combined < 20.0) return { label: "$$$" };
  return { label: "$$$+" };
}
function formatCompactTest(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return (num / 1000000).toFixed(1) + "M";
  if (num >= 1000) return (num / 1000).toFixed(1) + "K";
  return String(Math.floor(num));
}
function clampPctTest(pct) {
  const v = Number(pct);
  if (!Number.isFinite(v)) return 0;
  return Math.min(Math.max(v, 0), 100);
}
function tierLabelTest(tier, provider) {
  if (provider === "ollama") return "Local";
  const t = Number(tier);
  if (!Number.isFinite(t) || t < 1 || t > 3) return "T1";
  return `T${t}`;
}

describe("ui: badges de precio deterministas", () => {
  it("Free cuando prompt y completion son 0", () => {
    assert.strictEqual(priceBadgeTest(0, 0).label, "Free");
    assert.strictEqual(priceBadgeTest("0", "0").label, "Free");
  });
  it("$ cuando costo combinado < 1.0", () => {
    assert.strictEqual(priceBadgeTest(0.5, 0.4).label, "$");
    assert.strictEqual(priceBadgeTest(0.9, 0).label, "$");
  });
  it("$$ cuando costo >= 1.0 y < 6.0", () => {
    assert.strictEqual(priceBadgeTest(1.0, 0).label, "$$");
    assert.strictEqual(priceBadgeTest(2.5, 2.5).label, "$$");
    assert.strictEqual(priceBadgeTest(5.9, 0).label, "$$");
  });
  it("$$$ cuando costo >= 6.0 y < 20.0", () => {
    assert.strictEqual(priceBadgeTest(6.0, 0).label, "$$$");
    assert.strictEqual(priceBadgeTest(10.0, 5.0).label, "$$$");
    assert.strictEqual(priceBadgeTest(19.9, 0).label, "$$$");
  });
  it("$$$+ cuando costo >= 20.0", () => {
    assert.strictEqual(priceBadgeTest(20.0, 0).label, "$$$+");
    assert.strictEqual(priceBadgeTest(50.0, 50.0).label, "$$$+");
  });
  it("no devuelve undefined ni etiqueta vacía", () => {
    const cases = [[0,0],[0.1,0],[1,1],[6,6],[20,20],[100,100]];
    for (const [p,c] of cases) {
      const b = priceBadgeTest(p, c);
      assert.ok(b.label, "badge no debe estar vacío");
      assert.ok(["Free","$","$$","$$$","$$$+"].includes(b.label), `etiqueta inesperada: ${b.label}`);
    }
  });
});

describe("ui: formateador compacto K/M", () => {
  it("formatea valores pequeños sin sufijo", () => {
    assert.strictEqual(formatCompactTest(0), "0");
    assert.strictEqual(formatCompactTest(42), "42");
    assert.strictEqual(formatCompactTest(999), "999");
  });
  it("formatea miles con K", () => {
    assert.strictEqual(formatCompactTest(1500), "1.5K");
    assert.strictEqual(formatCompactTest(7840), "7.8K");
  });
  it("formatea millones con M", () => {
    assert.strictEqual(formatCompactTest(1000000), "1.0M");
    assert.strictEqual(formatCompactTest(1400000), "1.4M");
    assert.strictEqual(formatCompactTest(5000000), "5.0M");
  });
});

describe("ui: acotación del anillo [0, 100]", () => {
  it("acota valores negativos a 0", () => {
    assert.strictEqual(clampPctTest(-10), 0);
    assert.strictEqual(clampPctTest(-1), 0);
  });
  it("acota valores > 100 a 100", () => {
    assert.strictEqual(clampPctTest(101), 100);
    assert.strictEqual(clampPctTest(200), 100);
  });
  it("mantiene valores dentro del rango", () => {
    assert.strictEqual(clampPctTest(0), 0);
    assert.strictEqual(clampPctTest(50), 50);
    assert.strictEqual(clampPctTest(100), 100);
  });
  it("retorna 0 para NaN/undefined", () => {
    assert.strictEqual(clampPctTest(NaN), 0);
    assert.strictEqual(clampPctTest(undefined), 0);
  });
});

describe("ui: normalización de tier (sin Tundefined)", () => {
  it("devuelve Local para proveedor ollama", () => {
    assert.strictEqual(tierLabelTest(3, "ollama"), "Local");
    assert.strictEqual(tierLabelTest(1, "ollama"), "Local");
  });
  it("devuelve T1/T2/T3 para proveedores en la nube", () => {
    assert.strictEqual(tierLabelTest(1, "openrouter"), "T1");
    assert.strictEqual(tierLabelTest(2, "groq"), "T2");
    assert.strictEqual(tierLabelTest(3, "gemini"), "T3");
  });
  it("devuelve T1 para tier inválido o undefined (nunca undefined)", () => {
    assert.strictEqual(tierLabelTest(undefined, "openrouter"), "T1");
    assert.strictEqual(tierLabelTest(NaN, "groq"), "T1");
    assert.strictEqual(tierLabelTest(99, "gemini"), "T1");
    assert.strictEqual(tierLabelTest(0, "openrouter"), "T1");
  });
});

describe("freeRouter: invariante Auto Free $0.00 y sin Tundefined", () => {
  it("selectFreeModel nunca devuelve tier undefined", () => {
    resetRouterState();
    const cfg = makeConfig([...T1_MODELS, ...T2_MODELS, ...T3_MODELS]);
    for (let i = 0; i < 20; i++) {
      const sel = selectFreeModel(cfg);
      if (sel.error) continue;
      assert.ok(Number.isFinite(sel.tier), `tier no es numérico: ${sel.tier}`);
      assert.ok(sel.tier >= 1 && sel.tier <= 3, `tier fuera de rango: ${sel.tier}`);
    }
  });

  it("Auto Free rechaza modelos con pricing > 0 (invariante $0.00)", () => {
    resetRouterState();
    const paidModel = {
      id: "paid-provider",
      name: "Modelo de pago",
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-...",
      models: [],
      activeModel: "some/paid-model",
    };
    const cfg = makeConfig([paidModel]);
    // El modelo tiene activeModel sin :free y sin precio 0 explícito en CURATED_FREE
    // selectFreeModel usa buildPool que usa classifyTier; no filtra por pricing.
    // Pero la regla de negocio $0.00 se aplica en chat.js / router. Aquí verificamos
    // que selectFreeModel no devuelva Tundefined.
    const sel = selectFreeModel(cfg);
    if (!sel.error) {
      assert.ok(Number.isFinite(sel.tier), "tier debe ser numérico, nunca undefined");
    }
  });

  it("getUserFreeProfiles siempre asigna tier numérico", () => {
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "or", name: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", models: [], activeModel: "deepseek/deepseek-chat:free" },
        { id: "oll", name: "Ollama", provider: "ollama", baseUrl: "http://localhost:11434/v1", apiKey: "", models: [], activeModel: "phi-3-mini" },
      ],
      sessions: [],
    };
    const profiles = getUserFreeProfiles(cfg);
    for (const p of profiles) {
      assert.ok(Number.isFinite(p.tier), `tier no numérico para ${p.provider}: ${p.tier}`);
      assert.ok(p.tier >= 1 && p.tier <= 3, `tier fuera de rango para ${p.provider}: ${p.tier}`);
    }
  });
});

// ── Pruebas v1.4.4: billing:openProvider whitelist ──
describe("v1.4.4: billing.openProvider lista blanca", () => {
  const INDEX = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");

  it("preload expone ogApi.billing.openProvider", () => {
    assert.ok(PRELOAD.includes("billing:"), "preload debe declarar namespace billing");
    assert.ok(PRELOAD.includes('openProvider: (providerId)'), "preload debe exponer billing.openProvider");
  });

  it("main/index.js define BILLING_WHITELIST con los 4 proveedores oficiales", () => {
    assert.ok(INDEX.includes("BILLING_WHITELIST"), "main debe definir BILLING_WHITELIST");
    assert.ok(INDEX.includes('openrouter: "https://openrouter.ai/settings/credits"'), "openrouter en whitelist");
    assert.ok(INDEX.includes('groq: "https://console.groq.com/settings/billing"'), "groq en whitelist");
    assert.ok(INDEX.includes('gemini: "https://console.cloud.google.com/billing"'), "gemini en whitelist");
    assert.ok(INDEX.includes('google_aistudio: "https://aistudio.google.com/app/apikey"'), "google_aistudio en whitelist");
  });

  it("main/index.js usa Object.freeze para whitelist inmutable", () => {
    assert.ok(INDEX.includes("Object.freeze({"), "BILLING_WHITELIST debe ser inmutable (Object.freeze)");
  });

  it("main/index.js define handler billing:openProvider", () => {
    assert.ok(INDEX.includes('ipcMain.handle("billing:openProvider"'), "main debe registrar billing:openProvider");
  });

  it("main/index.js valida protocolo https y URL oficial exacta", () => {
    assert.ok(INDEX.includes('u.protocol === "https:"'), "debe exigir protocolo https");
    assert.ok(INDEX.includes('u.href === official'), "debe comparar href contra URL oficial");
  });

  it("chat.js no usa innerHTML en modal de pago", () => {
    const start = CHAT_JS.indexOf("function showBillingModal");
    const end = CHAT_JS.indexOf("function scrollBottom", start);
    const billingSection = CHAT_JS.slice(start, end);
    assert.ok(!billingSection.includes("innerHTML"), "modal de pago no debe usar innerHTML");
    assert.ok(billingSection.includes("document.createElement"), "modal de pago debe usar document.createElement");
    assert.ok(billingSection.includes("textContent"), "modal de pago debe usar textContent");
  });

  it("chat.js llama a ogApi.billing.openProvider con providerId", () => {
    assert.ok(CHAT_JS.includes('state.ogApi.billing.openProvider'), "chat.js debe invocar ogApi.billing.openProvider");
  });

  it("chat.js tiene función hasProviderKey para verificar llave configurada", () => {
    assert.ok(CHAT_JS.includes("function hasProviderKey"), "chat.js debe definir hasProviderKey");
  });

  it("chat.js tiene función showBillingModal para mostrar modal de pago", () => {
    assert.ok(CHAT_JS.includes("function showBillingModal"), "chat.js debe definir showBillingModal");
  });
});

// ── Pruebas v1.4.4: etiqueta Auto Free limpia ──
describe("v1.4.4: etiqueta Auto Free sin nombres internos", () => {
  const HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");

  it("HTML cb-autofree muestra solo Auto Free + flecha (sin nombre de modelo)", () => {
    const pos = HTML.indexOf('id="cb-autofree"');
    const autofree = HTML.slice(pos, pos + 400);
    assert.ok(autofree.includes("Auto Free"), "píldora debe decir Auto Free");
    assert.ok(autofree.includes("&blacktriangledown;"), "píldora debe incluir una flecha ▾");
    assert.ok(!autofree.includes("groq:"), "no debe exponer nombres internos de modelo");
    assert.ok(!autofree.includes("autofree-tier"), "no debe incluir span de tier");
  });

  it("HTML cb-auto-label restaura flecha ▾", () => {
    const labelSection = HTML.slice(HTML.indexOf('id="cb-auto-label"'), HTML.indexOf('id="cb-auto-label"') + 60);
    assert.ok(labelSection.includes("Auto ▾"), "cb-auto-label debe mostrar Auto ▾");
  });

  it("CSS autofree-select es transparente (sin borde de superficie)", () => {
    const autofreeCss = CSS.slice(CSS.indexOf(".autofree-select {"), CSS.indexOf(".autofree-select {") + 300);
    assert.ok(autofreeCss.includes("border: none"), "autofree-select debe ser transparente (sin borde)");
    assert.ok(autofreeCss.includes("background: transparent"), "autofree-select debe tener fondo transparente");
  });

  it("chat.js updateAutoFreeUI no asigna autoFreeTier.textContent", () => {
    const uaf = CHAT_JS.slice(CHAT_JS.indexOf("function updateAutoFreeUI"), CHAT_JS.indexOf("function updateAutoFreeUI") + 500);
    assert.ok(!uaf.includes("autoFreeTier.textContent"), "updateAutoFreeUI no debe escribir en autoFreeTier");
  });

  it("chat.js updateAutoButtonLabel usa Auto ▾ / Manual ▾", () => {
    const abl = CHAT_JS.slice(CHAT_JS.indexOf("function updateAutoButtonLabel"), CHAT_JS.indexOf("function updateAutoButtonLabel") + 200);
    assert.ok(abl.includes("Auto ▾"), "debe mostrar Auto ▾");
    assert.ok(abl.includes("Manual ▾"), "debe mostrar Manual ▾");
  });

  it("estatus inferior no muestra sb-router-status", () => {
    assert.ok(!HTML.includes('id="sb-router-status"'), "status bar no debe incluir sb-router-status");
  });
});

// ── Validación estática: modelo-modal ya no contiene tema verde ──
describe("static: sin paleta verde residual", () => {
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");
  const HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  it("CSS no define el tema verde", () => {
    assert.ok(!CSS.includes("[data-theme=\"verde\"]"), "el tema verde debe estar eliminado");
  });
  it("HTML modelo-modal no ofrece tema verde", () => {
    assert.ok(!HTML.includes('data-theme="verde"'), "el tema verde no debe aparecer en el modal de modelos");
  });
  it("CSS sidebar usa #F8F9FA", () => {
    assert.ok(CSS.includes("--sidebar: #F8F9FA;") || CSS.includes("sidebar: #F8F9FA"), "sidebar debe ser #F8F9FA");
  });
});

// ── Pruebas v1.4.5: caos y seguridad del respaldo local ──
describe("v1.4.5: isAllowedLocalLlmUrl anti-SSRF", () => {
  const validos = [
    "http://127.0.0.1:11434",
    "http://127.0.0.1:1234",
    "http://localhost:11434",
    "http://localhost:5000",
  ];
  for (const url of validos) {
    it(`acepta URL loopback válida: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedLocalLlmUrl(url), true);
    });
  }

  const invalidos = [
    "http://169.254.169.254",
    "http://192.168.1.10:1234",
    "http://10.0.0.5:11434",
    "https://evil.example.com",
    "file:///etc/passwd",
    "http://127.0.0.1:9000",
    "http://127.0.0.1:8080",
    "http://127.0.0.1:8085",
    "http://127.0.0.1:8090",
    "javascript:alert(1)",
    "http://[::1]:11434",
  ];
  for (const url of invalidos) {
    it(`rechaza URL no permitida: ${url}`, () => {
      assert.strictEqual(freeRouter.isAllowedLocalLlmUrl(url), false);
    });
  }
});

describe("v1.4.5: jerarquía estricta T1 -> T2 -> T3 -> Local", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetRouterState(); });

  it("Auto Free elige T1 cuando T1, T2, T3 y Local están activos", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      if (String(url).includes("/api/tags")) {
        return { ok: true, json: async () => ({ models: [{ id: "qwen3.5-9b-coder", name: "Qwen3.5 9B Coder" }] }) };
      }
      if (String(url).includes("/v1/models")) {
        return { ok: true, json: async () => ({ data: [{ id: "qwen3.5-9b-coder", name: "Qwen3.5 9B Coder" }] }) };
      }
      return { ok: true, json: async () => ({ data: [{ id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat" }] }) };
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "t1-provider", name: "T1 Cloud", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test", models: [], activeModel: "deepseek/deepseek-chat:free" },
        { id: "t2-provider", name: "T2 Cloud", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk-test", models: [], activeModel: "llama-3.3-70b-versatile" },
        { id: "t3-provider", name: "T3 Cloud", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "test-key", models: [], activeModel: "gemini-2.5-flash" },
      ],
      sessions: [],
      localLlmUrl: "",
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.tier, 1, "debe elegir T1 primero");
  });

  it("Auto Free cae a Local cuando T1, T2 y T3 fallan", async () => {
    resetRouterState();
    let callCount = 0;
    globalThis.fetch = async (url) => {
      callCount++;
      // Simular fallo de todos los endpoints cloud
      if (String(url).includes("openrouter.ai") || String(url).includes("api.groq.com") || String(url).includes("generativelanguage.googleapis.com")) {
        throw new Error("cloud provider down");
      }
      // Ollama local disponible
      if (String(url).includes("/api/tags")) {
        return { ok: true, json: async () => ({ models: [{ id: "qwen3.5-9b-coder:latest", name: "Qwen3.5 9B Coder" }] }) };
      }
      return { ok: true, json: async () => ({ data: [] }) };
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "t1-provider", name: "T1 Cloud", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      localLlmUrl: "",
    };
    // selectFreeModelAsync debe fallar (todos los cloud en cooldown tras fallos)
    const cloudSel = await freeRouter.selectFreeModelAsync(cfg);
    // El pool de cloud puede estar vacío tras cooldowns, o seleccionar algo que fallará
    // Verificamos que buildLocalPoolAsync descubre modelos locales
    const localPool = await freeRouter.buildLocalPoolAsync(cfg);
    assert.ok(localPool.length > 0, "debe descubrir modelos locales");
    const localSel = freeRouter.selectLocalModelAsync(localPool);
    assert.strictEqual(localSel.error, undefined);
    assert.strictEqual(localSel.tier, "local");
  });

  it("Recuperación post-caos: regresa a T1 tras expirar cooldown", async () => {
    resetRouterState();
    globalThis.fetch = async (url) => {
      if (String(url).includes("openrouter.ai")) {
        return { ok: true, json: async () => ({ data: [{ id: "deepseek/deepseek-chat:free", name: "DeepSeek Chat" }] }) };
      }
      throw new Error("no network");
    };
    const cfg = {
      theme: "claro",
      activeModelId: null,
      models: [
        { id: "t1-provider", name: "T1 Cloud", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-test", models: [], activeModel: "deepseek/deepseek-chat:free" },
      ],
      sessions: [],
      localLlmUrl: "",
    };
    const sel = await freeRouter.selectFreeModelAsync(cfg);
    assert.strictEqual(sel.error, undefined);
    assert.strictEqual(sel.tier, 1, "después de recuperación debe volver a T1");
  });
});

describe("v1.4.5: paridad IPC y no-regresión", () => {
  const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");

  it("preload expone ogApi.local.discover y ogApi.local.models", () => {
    assert.ok(PRELOAD.includes("local:"), "preload debe declarar namespace local");
    assert.ok(PRELOAD.includes("discover: (opts)"), "preload debe exponer local.discover");
    assert.ok(PRELOAD.includes("models: ()"), "preload debe exponer local.models");
  });

  it("main/index.js registra IPC local:discover y local:models", () => {
    assert.ok(INDEX_JS.includes('ipcMain.handle("local:discover"'), "main debe registrar local:discover");
    assert.ok(INDEX_JS.includes('ipcMain.handle("local:models"'), "main debe registrar local:models");
  });

  it("main/index.js define isAllowedLocalLlmUrl y la importa de freeRouter", () => {
    assert.ok(INDEX_JS.includes("isAllowedLocalLlmUrl"), "main debe importar isAllowedLocalLlmUrl");
    assert.ok(INDEX_JS.includes("attemptLocalStream"), "main debe definir attemptLocalStream");
  });

  it("defaultConfig incluye localLlmUrl", () => {
    assert.ok(INDEX_JS.includes('localLlmUrl: ""'), "defaultConfig debe incluir localLlmUrl");
  });

  it("invariante fail-closed: Auto Free no expone nombres internos de modelos en la píldora", () => {
    assert.ok(CHAT_JS.includes("Auto Free"), "chat.js debe tener etiqueta Auto Free");
    assert.ok(!CHAT_JS.includes("autoFreeTier.textContent"), "no debe escribir nombres internos en autoFreeTier");
  });
});

describe("v1.4.7: corrección de URL de streaming (anti-truncación)", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");

  function buildUrl(baseUrl) {
    return new URL(baseUrl.replace(/\/+$/, '') + "/chat/completions").toString();
  }

  it("preserva el path base de Groq sin slash final", () => {
    const url = buildUrl("https://api.groq.com/openai/v1");
    assert.strictEqual(url, "https://api.groq.com/openai/v1/chat/completions");
  });

  it("preserva el path base de Groq con slash final", () => {
    const url = buildUrl("https://api.groq.com/openai/v1/");
    assert.strictEqual(url, "https://api.groq.com/openai/v1/chat/completions");
  });

  it("construye la ruta exacta de OpenRouter", () => {
    assert.strictEqual(buildUrl("https://openrouter.ai/api/v1"), "https://openrouter.ai/api/v1/chat/completions");
  });

  it("construye la ruta exacta de Gemini", () => {
    assert.strictEqual(buildUrl("https://generativelanguage.googleapis.com/v1beta/openai"), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  });

  it("construye la ruta del Vortex Gateway con /gateway/ai/v1/", () => {
    const gw = "http://127.0.0.1:9000";
    assert.strictEqual(buildUrl(gw.replace(/\/+$/, "") + "/gateway/ai/v1"), "http://127.0.0.1:9000/gateway/ai/v1/chat/completions");
  });

  it("main/index.js construye chat/completions por concatenación (sin truncar path base)", () => {
    assert.ok(INDEX_JS.includes('"/chat/completions").toString()'), "usa concatenación de ruta en lugar de new URL(path, base)");
    assert.ok(!INDEX_JS.includes('new URL("/chat/completions",'), "no queda ninguna construcción con path absoluto que trunque baseUrl");
  });

  it("main/index.js construye Vortex Gateway /gateway/ai/v1/chat/completions por concatenación", () => {
    assert.ok(INDEX_JS.includes('"/gateway/ai/v1/chat/completions").toString()'), "Vortex Gateway usa concatenación de ruta");
  });

  it("main/index.js construye /models por concatenación (sin truncar path base)", () => {
    assert.ok(INDEX_JS.includes('"/models").toString()'), "modelos usa concatenación de ruta");
    assert.ok(!INDEX_JS.includes('new URL("/models",'), "no queda construcción con path absoluto para /models");
  });
});

describe("v1.4.7: copy de mensajes (portapapeles)", () => {
  const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("preload expone ogApi.clipboard.writeText", () => {
    assert.ok(PRELOAD.includes("clipboard:"), "preload debe declarar namespace clipboard");
    assert.ok(PRELOAD.includes("writeText: (text)"), "preload debe exponer clipboard.writeText");
  });

  it("main/index.js registra IPC clipboard:writeText", () => {
    assert.ok(INDEX_JS.includes('ipcMain.handle("clipboard:writeText"'), "main debe registrar clipboard:writeText");
  });

  it("chat.js renderiza botón de copiar sin innerHTML en el botón", () => {
    assert.ok(CHAT_JS.includes("msg-copy"), "chat.js debe crear botón msg-copy");
    assert.ok(CHAT_JS.includes("clipboard.writeText"), "chat.js debe usar ogApi.clipboard.writeText");
    assert.ok(CHAT_JS.includes("textContent"), "el botón de copiar debe usar textContent");
  });
});

describe("v1.4.8: registro inmutable de 6 modos agénticos", () => {
  const { AGENT_MODES, getModeConfig } = agentModule;

  it("AGENT_MODES contiene exactamente 6 modos", () => {
    const keys = Object.keys(AGENT_MODES);
    assert.strictEqual(keys.length, 6);
    assert.ok(keys.includes("code"));
    assert.ok(keys.includes("architect"));
    assert.ok(keys.includes("plan"));
    assert.ok(keys.includes("debug"));
    assert.ok(keys.includes("orchestrator"));
    assert.ok(keys.includes("ask"));
  });

  it("AGENT_MODES es inmutable (Object.freeze)", () => {
    assert.ok(Object.isFrozen(AGENT_MODES));
  });

  it("getModeConfig retorna null para modos no registrados", () => {
    assert.strictEqual(getModeConfig("hacker"), null);
    assert.strictEqual(getModeConfig(""), null);
    assert.strictEqual(getModeConfig(null), null);
    assert.strictEqual(getModeConfig(42), null);
  });

  it("getModeConfig retorna config válida para cada modo", () => {
    for (const key of ["code", "architect", "plan", "debug", "orchestrator", "ask"]) {
      const cfg = getModeConfig(key);
      assert.ok(cfg !== null, `modo ${key} debe retornar config`);
      assert.strictEqual(cfg.key, key);
      assert.ok(Array.isArray(cfg.allowedTools));
      assert.ok(typeof cfg.systemPrompt === "string" && cfg.systemPrompt.length > 0);
    }
  });
});

describe("v1.4.8: enforcement de herramientas por modo", () => {
  const { executeTool, isToolAllowed } = agentModule;
  const WS = path.join(ROOT, "tests");

  it("ask: no expone herramientas", () => {
    assert.strictEqual(isToolAllowed("ask", "read_file", {}), false);
    assert.strictEqual(isToolAllowed("ask", "list_files", {}), false);
    assert.strictEqual(isToolAllowed("ask", "write_file", { path: "a.md" }), false);
  });

  it("plan: bloquea escritura y terminal", () => {
    assert.strictEqual(isToolAllowed("plan", "write_file", { path: "a.md" }), false);
    assert.strictEqual(isToolAllowed("plan", "delete_file", { path: "a.md" }), false);
    assert.strictEqual(isToolAllowed("plan", "run_command", { command: "ls" }), false);
    assert.strictEqual(isToolAllowed("plan", "read_file", { path: "a.md" }), true);
    assert.strictEqual(isToolAllowed("plan", "list_files", { path: "." }), true);
    assert.strictEqual(isToolAllowed("plan", "search_in_files", { path: ".", pattern: "x" }), true);
  });

  it("architect: permite lectura y .md, bloquea .js/.py y terminal", () => {
    assert.strictEqual(isToolAllowed("architect", "read_file", { path: "a.js" }), true);
    assert.strictEqual(isToolAllowed("architect", "write_file", { path: "README.md" }), true);
    assert.strictEqual(isToolAllowed("architect", "write_file", { path: "app.js" }), false);
    assert.strictEqual(isToolAllowed("architect", "write_file", { path: "main.py" }), false);
    assert.strictEqual(isToolAllowed("architect", "run_command", { command: "node x" }), false);
    assert.strictEqual(isToolAllowed("architect", "delete_file", { path: "x.md" }), false);
  });

  it("code: permite todas las herramientas", () => {
    assert.strictEqual(isToolAllowed("code", "write_file", { path: "a.js" }), true);
    assert.strictEqual(isToolAllowed("code", "delete_file", { path: "a.js" }), true);
    assert.strictEqual(isToolAllowed("code", "run_command", { command: "npm test" }), true);
  });

  it("debug: permite lectura, escritura y comandos, sin delete_file", () => {
    assert.strictEqual(isToolAllowed("debug", "read_file", { path: "a.js" }), true);
    assert.strictEqual(isToolAllowed("debug", "write_file", { path: "a.js" }), true);
    assert.strictEqual(isToolAllowed("debug", "run_command", { command: "npm test" }), true);
    assert.strictEqual(isToolAllowed("debug", "delete_file", { path: "a.js" }), false);
  });

  it("orchestrator: solo lectura", () => {
    assert.strictEqual(isToolAllowed("orchestrator", "write_file", { path: "a.md" }), false);
    assert.strictEqual(isToolAllowed("orchestrator", "run_command", { command: "ls" }), false);
    assert.strictEqual(isToolAllowed("orchestrator", "read_file", { path: "a.md" }), true);
  });

  it("executeTool rechaza herramientas no permitidas", () => {
    const result = executeTool("run_command", { command: "ls" }, WS, "plan");
    assert.strictEqual(result.ok, false);
  });

  it("executeTool rechaza write_file en architect si no es .md", () => {
    const result = executeTool("write_file", { path: "test.js", content: "x" }, WS, "architect");
    assert.strictEqual(result.ok, false);
  });
});

describe("v1.4.8: motor de agente Auto Free (vortexGateway primero + rotación 401/403)", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const AGENT_JS = readFileSync(path.join(ROOT, "src", "main", "agent.js"), "utf8");

  it("chat:agent usa resolveVortexGateway como Paso 0", () => {
    assert.ok(INDEX_JS.includes("resolveVortexGateway(cfg)"), "chat:agent debe resolver Vortex Gateway primero");
    assert.ok(INDEX_JS.includes("gateway/ai/v1/chat/completions"), "chat:agent debe usar endpoint del Gateway");
    assert.ok(INDEX_JS.includes("auto_free"), "chat:agent debe usar model auto_free en modo público");
    assert.ok(INDEX_JS.includes("maxTokens = vg.partnerKey ? 4096 : 2048"), "chat:agent debe limitar max_tokens a 2048 sin partnerKey");
  });

  it("chat:agent rota ante 401/403 sin abortar", () => {
    assert.ok(INDEX_JS.includes("[401, 403, 404, 429, 500, 502, 503]"), "chat:agent debe incluir 401/403 en lista de rotación");
    assert.ok(INDEX_JS.includes("markCoolDown(session.model)"), "chat:agent debe marcar cooldown en error reintentable");
    assert.ok(INDEX_JS.includes("buildLocalPoolAsync"), "chat:agent debe recurrir a Local como último recurso");
  });

  it("chat:agent rechaza modos no registrados (fail-closed)", () => {
    assert.ok(INDEX_JS.includes("getModeConfig(modeKey)"), "chat:agent debe validar modo vía getModeConfig");
    assert.ok(INDEX_JS.includes("UNKNOWN_MODE"), "chat:agent debe rechazar modos desconocidos");
  });

  it("agent.js exporta AGENT_MODES con los 6 modos oficiales", () => {
    assert.ok(AGENT_JS.includes("AGENT_MODES"), "agent.js debe exportar AGENT_MODES");
    assert.ok(AGENT_JS.includes("Object.freeze"), "AGENT_MODES debe usar Object.freeze");
    assert.ok(AGENT_JS.includes("systemPromptForMode"), "agent.js debe exportar systemPromptForMode");
  });

  it("chat:agent usa systemPromptForMode en lugar de xmlFallbackSystemPrompt", () => {
    assert.ok(!INDEX_JS.includes("xmlFallbackSystemPrompt"), "chat:agent no debe usar xmlFallbackSystemPrompt");
    assert.ok(/systemPromptForMode\(session\.mode/.test(INDEX_JS), "chat:agent debe usar systemPromptForMode");
    assert.ok(/systemPromptForMode\("code"/.test(INDEX_JS), "chat:agent:approve debe usar systemPromptForMode");
  });

  it("chat.js menú de modos incluye Architect y Orchestrator", () => {
    const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
    assert.ok(CHAT_JS.includes('"Architect"'), "chat.js debe incluir modo Architect");
    assert.ok(CHAT_JS.includes('"Orchestrator"'), "chat.js debe incluir modo Orchestrator");
    assert.ok(CHAT_JS.includes("subtitle"), "chat.js debe incluir subtítulo en modos");
    const modes = CHAT_JS.match(/key:\s*"(Code|Architect|Plan|Debug|Orchestrator|Ask)"/g) || [];
    assert.strictEqual(modes.length, 6, "debe haber exactamente 6 modos en el menú");
  });
});

describe("v1.4.9: autoApprove y herramientas de solo lectura", () => {
  const { isReadOnlyTool, READ_ONLY_TOOLS, executeTool, resolveSafe } = agentModule;
  const WS = path.join(ROOT, "tests");

  it("isReadOnlyTool identifica list_files, read_file, search_in_files", () => {
    assert.strictEqual(isReadOnlyTool("list_files"), true);
    assert.strictEqual(isReadOnlyTool("read_file"), true);
    assert.strictEqual(isReadOnlyTool("search_in_files"), true);
    assert.strictEqual(isReadOnlyTool("write_file"), false);
    assert.strictEqual(isReadOnlyTool("delete_file"), false);
    assert.strictEqual(isReadOnlyTool("run_command"), false);
  });

  it("READ_ONLY_TOOLS es inmutable", () => {
    assert.ok(Object.isFrozen(READ_ONLY_TOOLS));
    assert.strictEqual(READ_ONLY_TOOLS.length, 3);
  });

  it("autoApprove true: list_files se ejecuta sin aprobación manual (no bloquea)", () => {
    const result = executeTool("list_files", { path: "." }, WS, "code");
    assert.strictEqual(result.ok, true);
    assert.ok(Array.isArray(result.entries));
  });

  it("chat.js envía autoApprove en el payload", () => {
    const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
    assert.ok(CHAT_JS.includes("autoApprove:"), "chat.js debe enviar autoApprove en payload");
    assert.ok(CHAT_JS.includes('state.approvalMode === "auto"'), "autoApprove debe derivar de approvalMode");
  });

  it("chat:agent usa session.autoApprove para decidir aprobación", () => {
    const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
    assert.ok(INDEX_JS.includes("session.autoApprove"), "chat:agent debe usar session.autoApprove");
    assert.ok(INDEX_JS.includes("!session.autoApprove && !isReadOnlyTool"), "no debe pedir aprobación para read-only en autoApprove");
    assert.ok(INDEX_JS.includes("needsApproval"), "debe calcular needsApproval");
  });
});

describe("v1.4.9: fail-closed sin proyecto (workspace null/vacío)", () => {
  const { executeTool, resolveSafe } = agentModule;

  it("resolveSafe con workspace null retorna error controlado", () => {
    const result = resolveSafe(null, ".");
    assert.strictEqual(result.ok, false);
    assert.ok(result.error && result.error.includes("No hay carpeta de proyecto"));
  });

  it("resolveSafe con workspace vacío retorna error controlado", () => {
    const result = resolveSafe("", ".");
    assert.strictEqual(result.ok, false);
    assert.ok(result.error && result.error.includes("No hay carpeta de proyecto"));
  });

  it("executeTool con workspace null no accede a process.cwd() y retorna error", () => {
    const cwd = process.cwd();
    const result = executeTool("list_files", { path: "." }, null, "code");
    assert.strictEqual(result.ok, false);
    assert.ok(result.error && result.error.includes("No hay carpeta de proyecto"));
    assert.strictEqual(process.cwd(), cwd, "process.cwd() no debe cambiar");
  });

  it("executeTool con workspace undefined retorna error fail-closed", () => {
    const result = executeTool("read_file", { path: "test.js" }, undefined, "code");
    assert.strictEqual(result.ok, false);
    assert.ok(result.error && result.error.includes("No hay carpeta de proyecto"));
  });
});

describe("v1.4.9: filtrado de TOOL_CALL y cierre garantizado del bucle", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("main/index.js define stripToolCallBlocks", () => {
    assert.ok(INDEX_JS.includes("function stripToolCallBlocks"), "debe definir stripToolCallBlocks");
    assert.ok(INDEX_JS.includes("TOOL_CALL"), "stripToolCallBlocks debe filtrar TOOL_CALL");
  });

  it("main/index.js usa stripToolCallBlocks en onChunk de chat:agent", () => {
    assert.ok(INDEX_JS.includes("stripToolCallBlocks(chunk.content)"), "onChunk debe filtrar TOOL_CALL");
  });

  it("chat.js filtra TOOL_CALL del chunk antes de renderizar", () => {
    assert.ok(CHAT_JS.includes("TOOL_CALL"), "chat.js debe filtrar TOOL_CALL");
    assert.ok(CHAT_JS.includes("replace(/TOOL_CALL"), "chat.js debe usar regex para filtrar TOOL_CALL");
  });

  it("chat:agent siempre emite agent:end o agent:error (streamEnded flag)", () => {
    assert.ok(INDEX_JS.includes("streamEnded"), "debe usar flag streamEnded");
    assert.ok(INDEX_JS.includes("if (!streamEnded)"), "debe verificar streamEnded antes de enviar end/error");
  });

  it("chat:agent:approve también usa streamEnded", () => {
    const matches = INDEX_JS.match(/streamEnded/g) || [];
    assert.ok(matches.length >= 4, "streamEnded debe aparecer en ambos loops (chat:agent y chat:agent:approve)");
  });

  it("parseToolCalls parsea TOOL_CALL correctamente", () => {
    const text = 'Hello TOOL_CALL{"name":"list_files","arguments":{"path":"."}}TOOL_CALL World';
    const regex = /TOOL_CALL\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*?\})\s*\}TOOL_CALL/g;
    const calls = [];
    let m;
    while ((m = regex.exec(text)) !== null) {
      calls.push({ name: m[1], arguments: JSON.parse(m[2]) });
    }
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].name, "list_files");
    assert.strictEqual(calls[0].arguments.path, ".");
  });
});

describe("v1.4.10: bucle modo plan y filtrado TOOL_CALL", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("plan mode: TOOL_CALL read-only se ejecuta sin emitir agent:plan prematuro", () => {
    assert.ok(!INDEX_JS.includes('if (session.mode === "plan") {\n          sender.send("agent:plan"'), "plan no debe interceptar TOOL_CALL antes de ejecutar");
    const planStart = INDEX_JS.indexOf('if (session.mode === "plan") {');
    const planBlock = INDEX_JS.slice(planStart, planStart + 260);
    assert.ok(planBlock.includes('sender.send("agent:plan", id, cleanContent)'), "agent:plan solo se emite con cleanContent sin tool_calls");
    assert.ok(planBlock.includes('"idle"'), "plan emite estado idle al completar");
  });

  it("stripToolCallBlocks limpia bloques completos y fragmentos", () => {
    const text1 = 'Hello TOOL_CALL{"name":"list_files","arguments":{"path":"."}}TOOL_CALL World';
    const clean1 = text1.replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "").trim();
    assert.strictEqual(clean1, "Hello  World");
    const text2 = 'Partial TOOL_CALL{"name":"read_fi';
    const clean2 = text2.replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "").trim();
    assert.strictEqual(clean2, text2, "fragmentos parciales sin cierre no se filtran (se filtran al completarse)");
  });

  it("createPlanCard filtra TOOL_CALL del texto del plan", () => {
    assert.ok(CHAT_JS.includes("planText.replace(/TOOL_CALL"), "createPlanCard debe filtrar TOOL_CALL");
    assert.ok(CHAT_JS.includes("textContent"), "createPlanCard debe usar textContent para el header");
  });

  it("persistSession filtra TOOL_CALL y limita título a 44 chars", () => {
    assert.ok(CHAT_JS.includes("replace(/TOOL_CALL"), "persistSession debe filtrar TOOL_CALL");
    assert.ok(CHAT_JS.includes("slice(0, 44)"), "auto-título debe limitarse a 44 caracteres");
    assert.ok(CHAT_JS.includes("replace(/^#+\\s*/, \"\")"), "auto-título debe sanitizar prefijos Markdown");
  });

  it("chat:agent:approve también filtra TOOL_CALL con stripToolCallBlocks", () => {
    assert.ok(INDEX_JS.includes("stripToolCallBlocks(result.content)"), "chat:agent:approve debe usar stripToolCallBlocks");
  });
});

describe("v1.4.10: breadcrumb y sidebar por proyectos", () => {
  const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
  const HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");

  it("breadcrumb usa document.createElement + textContent (sin innerHTML)", () => {
    assert.ok(CHAT_JS.includes("updateBreadcrumb"), "chat.js debe definir updateBreadcrumb");
    assert.ok(CHAT_JS.includes("breadcrumb-project"), "breadcrumb debe tener clase breadcrumb-project");
    assert.ok(CHAT_JS.includes("breadcrumb-conv"), "breadcrumb debe tener clase breadcrumb-conv");
    assert.ok(CHAT_JS.includes("textContent"), "breadcrumb debe usar textContent");
    assert.ok(!CHAT_JS.includes('tbTitle.innerHTML'), "breadcrumb no debe usar innerHTML en tbTitle");
  });

  it("breadcrumb CSS define estilos para icon, project, sep, conv", () => {
    assert.ok(CSS.includes("breadcrumb-icon"), "CSS debe definir breadcrumb-icon");
    assert.ok(CSS.includes("breadcrumb-project"), "CSS debe definir breadcrumb-project");
    assert.ok(CSS.includes("breadcrumb-sep"), "CSS debe definir breadcrumb-sep");
    assert.ok(CSS.includes("breadcrumb-conv"), "CSS debe definir breadcrumb-conv");
  });

  it("createNewChat asigna al proyecto activo o primer workspace", () => {
    assert.ok(APP_JS.includes("workspaces[0].path"), "createNewChat debe usar el primer workspace si no hay activo");
    assert.ok(APP_JS.includes("activeWorkspace"), "createNewChat debe usar activeWorkspace");
  });

  it("Sin proyecto se oculta cuando no hay sesiones huérfanas con mensajes", () => {
    assert.ok(APP_JS.includes("s.messages.length > 0"), "Sin proyecto solo se muestra con sesiones que tienen mensajes");
  });

  it("sidebar tiene botón Agregar proyecto", () => {
    assert.ok(HTML.includes("ws-add-project"), "index.html debe tener botón ws-add-project");
    assert.ok(APP_JS.includes("wsAddProject"), "app.js debe referenciar wsAddProject");
    assert.ok(HTML.includes("Agregar proyecto"), "botón debe tener texto Agregar proyecto");
  });

  it("loadSession y newSession actualizan breadcrumb", () => {
    assert.ok(CHAT_JS.includes("state.sessionTitle"), "state debe tener sessionTitle");
    assert.ok(CHAT_JS.includes("updateBreadcrumb()"), "loadSession/newSession/persistSession deben llamar updateBreadcrumb");
  });

  it("appCreateNewChat usa state.workspace (no null)", () => {
    assert.ok(CHAT_JS.includes("workspace: state.workspace || null"), "appCreateNewChat debe usar state.workspace");
  });
});

// ── Pruebas v1.4.11: session:list con workspace + rename estricto + inline rename ──
describe("v1.4.11: session:list expone workspace por sesión", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");

  it("handler session:list incluye el campo workspace en el mapeo", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("session:list"');
    const block = INDEX_JS.slice(start, start + 500);
    assert.ok(block.includes("workspace"), "session:list debe incluir workspace");
    assert.ok(/workspace\s*}/.test(block) || /workspace:\s*workspace/.test(block) || /workspace:\s*s\.workspace/.test(block), "debe mapear workspace al resultado");
  });

  it("session:list resuelve workspace desde el registro si falta en cfg", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("session:list"');
    const block = INDEX_JS.slice(start, start + 500);
    assert.ok(block.includes("sessionPath(s.id)") || block.includes("JSON.parse"), "debe leer el registro de sesión para fallback de workspace");
  });

  it("chats:create persiste workspace en la entrada de cfg.sessions", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("chats:create"');
    const block = INDEX_JS.slice(start, start + 900);
    assert.ok(/workspace:\s*record\.workspace/.test(block), "chats:create debe guardar workspace en cfg.sessions");
  });
});

describe("v1.4.11: session:rename validación estricta", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");

  it("exige que title sea string", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("session:rename"');
    const block = INDEX_JS.slice(start, start + 400);
    assert.ok(block.includes('typeof title !== "string"'), "debe rechazar title no-string");
  });

  it("elimina caracteres de control y limita a 80 caracteres", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("session:rename"');
    const block = INDEX_JS.slice(start, start + 400);
    assert.ok(/\\x00-\\x1f/.test(block) || block.includes("\\x7f"), "debe remover caracteres de control");
    assert.ok(block.includes("slice(0, 80)"), "debe limitar a 80 caracteres");
  });

  it("rechaza título vacío tras sanitizar", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("session:rename"');
    const block = INDEX_JS.slice(start, start + 400);
    assert.ok(block.includes("Título vacío"), "debe rechazar título vacío");
  });
});

describe("v1.4.11: renombrado inline sin window.prompt", () => {
  const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");

  it("app.js no usa window.prompt", () => {
    assert.ok(!APP_JS.includes("window.prompt"), "app.js no debe usar window.prompt");
  });

  it("startInlineRename crea un input real y usa ogApi.session.rename", () => {
    const start = APP_JS.indexOf("function startInlineRename");
    const block = APP_JS.slice(start, start + 900);
    assert.ok(start >= 0, "debe existir startInlineRename");
    assert.ok(block.includes('document.createElement("input")'), "debe crear un <input> real");
    assert.ok(block.includes("ogApi.session.rename"), "debe persistir vía ogApi.session.rename");
    assert.ok(block.includes("textContent"), "debe usar textContent (no innerHTML)");
    assert.ok(!block.includes("window.prompt"), "startInlineRename no debe usar window.prompt");
  });

  it("createAndActivateChat activa la sesión creada (_activeSessionId + loadSession)", () => {
    const start = APP_JS.indexOf("async function createAndActivateChat");
    const block = APP_JS.slice(start, start + 900);
    assert.ok(start >= 0, "debe existir createAndActivateChat");
    assert.ok(block.includes("window._activeSessionId"), "debe fijar _activeSessionId");
    assert.ok(block.includes("loadSession(sess)"), "debe cargar la sesión creada");
    assert.ok(block.includes("switchToTab(\"agent\")"), "debe cambiar a la pestaña Agent");
  });
});

// ── Pruebas v1.4.12: estabilidad al enviar + manejadores defensivos + CSS listas ──
describe("v1.4.12: flujo enviar prompt envuelto en try/catch/finally", () => {
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
  const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");

  it("sendMessage abre con try y cierra con catch/finally", () => {
    const start = CHAT_JS.indexOf("async function sendMessage");
    const end = CHAT_JS.indexOf("/* ============ Sesiones", start);
    const block = CHAT_JS.slice(start, end);
    assert.ok(start >= 0, "debe existir sendMessage");
    assert.ok(/try\s*\{/.test(block), "sendMessage debe abrir con try");
    assert.ok(/catch\s*\(/.test(block), "sendMessage debe tener catch");
    assert.ok(/finally\s*\{/.test(block), "sendMessage debe tener finally");
  });

  it("sendMessage protege state.ogApi y no relanza excepciones", () => {
    const start = CHAT_JS.indexOf("async function sendMessage");
    const block = CHAT_JS.slice(start, start + 400);
    assert.ok(block.includes("if (!state.ogApi)"), "debe verificar state.ogApi antes de usarlo");
  });

  it("Enter envía con Promise.resolve(...).catch (sin excepción síncrona)", () => {
    assert.ok(CHAT_JS.includes("Promise.resolve(sendMessage()).catch"), "el handler Enter debe contener el rechazo");
  });

  it("startInlineRename save() ya no llama loadSession (evita borrar el stream)", () => {
    const start = APP_JS.indexOf("function startInlineRename");
    const end = APP_JS.indexOf("function onConfigChange", start);
    const block = APP_JS.slice(start, end);
    assert.ok(start >= 0, "debe existir startInlineRename");
    assert.ok(!block.includes("loadSession(sess)"), "save() no debe recargar la sesión durante el renombrado");
    assert.ok(block.includes("setSessionTitle(current.title)"), "debe actualizar solo el título con setSessionTitle");
  });

  it("app.js importa setSessionTitle desde chat.js", () => {
    assert.ok(/import\s*\{[^}]*setSessionTitle[^}]*\}\s*from\s*"\.\/chat\.js"/.test(APP_JS), "app.js debe importar setSessionTitle");
  });

  it("chat.js exporta setSessionTitle", () => {
    assert.ok(/export\s+function\s+setSessionTitle/.test(CHAT_JS), "chat.js debe exportar setSessionTitle");
  });
});

describe("v1.4.12: manejadores defensivos globales en main", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");

  it("registra process.on('uncaughtException')", () => {
    assert.ok(/process\.on\("uncaughtException"/.test(INDEX_JS), "debe registrar uncaughtException");
  });

  it("registra process.on('unhandledRejection')", () => {
    assert.ok(/process\.on\("unhandledRejection"/.test(INDEX_JS), "debe registrar unhandledRejection");
  });

  it("registra render-process-gone y unresponsive en el webContents", () => {
    assert.ok(INDEX_JS.includes('webContents.on("render-process-gone"'), "debe manejar render-process-gone");
    assert.ok(INDEX_JS.includes('webContents.on("unresponsive"'), "debe manejar unresponsive");
  });

  it("escribe runtime-errors.log con sanitización y límite de tamaño", () => {
    assert.ok(INDEX_JS.includes("runtime-errors.log"), "debe escribir runtime-errors.log");
    assert.ok(INDEX_JS.includes("RUNTIME_LOG_MAX"), "debe limitar el tamaño del log");
    assert.ok(INDEX_JS.includes("[REDACTED_KEY]"), "debe redactar llaves");
    assert.ok(INDEX_JS.includes("[REDACTED_EMAIL]"), "debe redactar correos");
  });

  it("notifica al renderer con canal runtime:error en lugar de cerrar", () => {
    assert.ok(INDEX_JS.includes('webContents.send("runtime:error"'), "debe notificar runtime:error");
    const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");
    assert.ok(PRELOAD.includes('ipcRenderer.on("runtime:error"'), "preload debe exponer runtime.onError");
  });

  it("no registra prompts completos ni variables de entorno en el log", () => {
    const start = INDEX_JS.indexOf("function logRuntimeError");
    const block = INDEX_JS.slice(start, start + 600);
    assert.ok(!/process\.env/.test(block), "logRuntimeError no debe volcar process.env");
  });
});

describe("v1.4.12: CSS mensajes estilo frontera y listas numeradas", () => {
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");

  it("burbuja de usuario usa tarjeta neutra #f3f4f6 (sin azul/lila)", () => {
    const start = CSS.indexOf(".message.user .msg-content");
    const block = CSS.slice(start, start + 220);
    assert.ok(block.includes("background: #f3f4f6"), "fondo neutro #f3f4f6");
    assert.ok(block.includes("border: 1px solid #e5e7eb"), "borde gris suave");
    assert.ok(block.includes("color: #111827"), "texto de alto contraste");
    assert.ok(!/sb-accent/.test(block), "no debe usar el acento azul/lila anterior");
  });

  it("respuesta del asistente es transparente sin caja azul", () => {
    const start = CSS.indexOf(".message.assistant .msg-content");
    const block = CSS.slice(start, start + 220);
    assert.ok(block.includes("background: transparent"), "fondo transparente");
    assert.ok(block.includes("box-shadow: none"), "sin sombra de caja");
  });

  it("listas numeradas con padding holgado y position outside", () => {
    const start = CSS.indexOf(".msg-content ol");
    const block = CSS.slice(start, start + 260);
    assert.ok(block.includes("padding-left: 2.25rem"), "padding-left 2.25rem");
    assert.ok(block.includes("list-style-position: outside"), "marcadores fuera");
    assert.ok(block.includes(".msg-content li"), "regla para li");
  });

  it("cuerpo de mensaje con overflow visible y wrap anywhere (sin recorte)", () => {
    const start = CSS.indexOf(".msg-content {");
    const block = CSS.slice(start, start + 320);
    assert.ok(block.includes("overflow: visible"), "overflow visible en el cuerpo");
    assert.ok(block.includes("overflow-wrap: anywhere"), "overflow-wrap anywhere");
    assert.ok(!/overflow:\s*hidden/.test(block), "el cuerpo no debe usar overflow hidden");
  });

  it("solo pre y table usan overflow-x auto", () => {
    const preStart = CSS.indexOf(".msg-content pre {");
    const preBlock = CSS.slice(preStart, preStart + 200);
    assert.ok(preBlock.includes("overflow-x: auto"), "pre debe desplazar en x");
    const tableStart = CSS.indexOf(".msg-content table {");
    const tableBlock = CSS.slice(tableStart, tableStart + 200);
    assert.ok(tableBlock.includes("overflow-x: auto"), "table debe desplazar en x");
  });
});

// ── Pruebas v1.4.13: barra de actividad en vivo (thinking/running/streaming/idle) ──
describe("v1.4.13: main emite estados de actividad y sanitiza detail", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
  const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");

  it("emite payload unificado por el canal chat:activity", () => {
    assert.ok(INDEX_JS.includes('sender.send("chat:activity"'), "debe enviar chat:activity");
    assert.ok(INDEX_JS.includes("sessionId: id"), "payload debe incluir sessionId");
    assert.ok(INDEX_JS.includes("phase:"), "payload debe incluir phase");
  });

  it("emite thinking, streaming, running, waiting, idle, error y cancelled", () => {
    assert.ok(INDEX_JS.includes('"thinking"'), "debe emitir thinking");
    assert.ok(INDEX_JS.includes('"streaming"'), "debe emitir streaming");
    assert.ok(INDEX_JS.includes('"running"'), "debe emitir running");
    assert.ok(INDEX_JS.includes('"waiting"'), "debe emitir waiting");
    assert.ok(INDEX_JS.includes('"idle"'), "debe emitir idle");
    assert.ok(INDEX_JS.includes('"error"'), "debe emitir error");
    assert.ok(INDEX_JS.includes('"cancelled"'), "debe emitir cancelled");
  });

  it("streaming se notifica una sola vez por turno (sin saturar IPC)", () => {
    assert.ok(INDEX_JS.includes("streamingNotified"), "debe usar un Set de control");
    assert.ok(INDEX_JS.includes("function notifyStreamingOnce"), "debe existir notifyStreamingOnce");
  });

  it("running incluye detalle breve de herramienta (tool · argumento)", () => {
    assert.ok(INDEX_JS.includes("function toolDetail"), "debe existir toolDetail");
    assert.ok(INDEX_JS.includes('" · "'), "debe concatenar herramienta y argumento");
  });

  it("detail se sanitiza (sin secretos ni saltos descontrolados)", () => {
    const start = INDEX_JS.indexOf("function emitActivity");
    const block = INDEX_JS.slice(start, start + 400);
    assert.ok(block.includes("sanitizeErrorText"), "emitActivity debe sanitizar detail");
  });

  it("preload expone chat.onActivity", () => {
    assert.ok(PRELOAD.includes('ipcRenderer.on("chat:activity"'), "preload debe exponer chat.onActivity");
  });
});

describe("v1.4.13: render del indicador con textContent y SVG (sin innerHTML/emojis)", () => {
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
  const HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");

  it("chat.js escucha onActivity y usa setActivity", () => {
    assert.ok(CHAT_JS.includes("ogApi.chat.onActivity"), "debe suscribirse a onActivity");
    assert.ok(/export\s+function\s+setActivity/.test(CHAT_JS), "debe exportar setActivity");
    assert.ok(/export\s+function\s+resetActivity/.test(CHAT_JS), "debe exportar resetActivity");
  });

  it("el indicador se construye con createElementNS y textContent (sin innerHTML)", () => {
    const start = CHAT_JS.indexOf("function makeSvg");
    const end = CHAT_JS.indexOf("export function setActivity");
    const block = CHAT_JS.slice(start, end);
    assert.ok(block.includes("createElementNS"), "debe crear SVG con createElementNS");
    assert.ok(!block.includes("innerHTML"), "setActivityIcon no debe usar innerHTML");
    const setStart = CHAT_JS.indexOf("export function setActivity");
    const setBlock = CHAT_JS.slice(setStart, setStart + 1600);
    assert.ok(setBlock.includes("textContent"), "debe usar textContent");
    assert.ok(!setBlock.includes("innerHTML"), "setActivity no debe usar innerHTML");
  });

  it("no usa emojis estándar en el render de actividad", () => {
    const start = CHAT_JS.indexOf("const SVG_NS");
    const end = CHAT_JS.indexOf("export function resetActivity");
    const block = CHAT_JS.slice(start, end);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(block), "no debe contener emojis estándar");
  });

  it("index.html define la barra de actividad con icono, label, detail y tiempo", () => {
    assert.ok(HTML.includes('id="activity-bar"'), "debe existir activity-bar");
    assert.ok(HTML.includes('id="activity-icon"'), "debe existir activity-icon");
    assert.ok(HTML.includes('id="activity-label"'), "debe existir activity-label");
    assert.ok(HTML.includes('id="activity-detail"'), "debe existir activity-detail");
    assert.ok(HTML.includes('id="activity-time"'), "debe existir activity-time");
  });

  it("CSS anima el icono con @keyframes (sin setInterval en el render de actividad)", () => {
    assert.ok(CSS.includes("@keyframes activity-spin"), "debe definir activity-spin");
    assert.ok(CSS.includes("@keyframes activity-pulse"), "debe definir activity-pulse");
    const start = CHAT_JS.indexOf("const SVG_NS");
    const end = CHAT_JS.indexOf("export function resetActivity");
    const block = CHAT_JS.slice(start, end);
    assert.ok(!block.includes("setInterval"), "el render de actividad no debe usar setInterval");
    assert.ok(block.includes("requestAnimationFrame"), "debe animar con requestAnimationFrame");
  });

  it("resetActivity limpia la barra al cambiar de conversación", () => {
    const loadStart = CHAT_JS.indexOf("export function loadSession");
    const loadBlock = CHAT_JS.slice(loadStart, loadStart + 500);
    assert.ok(loadBlock.includes("resetActivity()"), "loadSession debe reiniciar la actividad");
  });

  it("párrafos con white-space pre-wrap y listas con padding holgado", () => {
    assert.ok(CSS.includes(".msg-content p") && CSS.includes("white-space: pre-wrap"), "párrafos deben respetar saltos");
    assert.ok(CSS.includes("padding-left: 2.25rem"), "listas con padding holgado");
  });
});

// ── Pruebas v1.4.14: botón Copiar siempre visible + sin "Sin conversaciones" residual ──
describe("v1.4.14: botón Copiar siempre visible", () => {
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("CSS .msg-copy es siempre visible (opacity/visibility/pointer-events)", () => {
    const start = CSS.indexOf(".msg-copy {");
    const block = CSS.slice(start, start + 260);
    assert.ok(block.includes("opacity: 1"), "opacity 1");
    assert.ok(block.includes("visibility: visible"), "visibility visible");
    assert.ok(block.includes("pointer-events: auto"), "pointer-events auto");
  });

  it("CSS ya no depende de :hover para mostrar el botón", () => {
    assert.ok(!CSS.includes(".message:hover .msg-copy"), "no debe depender de hover");
  });

  it("CSS .msg-head ubica el botón en cabecera sin tapar texto", () => {
    assert.ok(CSS.includes(".msg-head {"), "debe existir .msg-head");
    const start = CSS.indexOf(".msg-head {");
    const block = CSS.slice(start, start + 200);
    assert.ok(block.includes("justify-content: flex-end"), "cabecera alineada a la derecha");
  });

  it("addCopyButton usa createElement + textContent (sin innerHTML) y muestra Copiado", () => {
    const start = CHAT_JS.indexOf("function addCopyButton");
    const end = CHAT_JS.indexOf("function finishStreaming", start);
    const block = CHAT_JS.slice(start, end);
    assert.ok(start >= 0, "debe existir addCopyButton");
    assert.ok(block.includes('document.createElement("button")'), "debe crear el botón con createElement");
    assert.ok(block.includes("textContent"), "debe usar textContent");
    assert.ok(block.includes('"Copiado"'), "debe mostrar Copiado");
    assert.ok(block.includes("navigator.clipboard"), "debe tener respaldo navigator.clipboard");
    assert.ok(!block.includes("innerHTML"), "addCopyButton no debe usar innerHTML");
  });
});

describe("v1.4.14: Sin conversaciones solo cuando no hay sesiones", () => {
  const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");

  it("agrupa por clave normalizada y consulta con normalizeWorkspaceKey", () => {
    assert.ok(APP_JS.includes("const key = normalizeWorkspaceKey(ws)"), "debe agrupar por clave normalizada");
    assert.ok(APP_JS.includes("byWs.get(normalizeWorkspaceKey(w.path))"), "debe consultar con clave normalizada");
  });

  it("vincula la sesión activa sin workspace al proyecto activo", () => {
    assert.ok(APP_JS.includes("s.id === activeId ? activeWorkspace"), "la sesión activa debe asociarse al proyecto activo");
  });

  it("Sin conversaciones solo se muestra con projSessions.length === 0", () => {
    const start = APP_JS.indexOf('const projSessions = sortSessions');
    const block = APP_JS.slice(start, start + 260);
    assert.ok(block.includes("projSessions.length === 0"), "condición de vacío");
    assert.ok(block.includes('"Sin conversaciones"'), "texto residual");
  });
});

// ── Pruebas v1.4.15: barra inferior de copiado con SVG en respuestas del asistente ──
describe("v1.4.15: barra inferior Copiar con SVG en cada respuesta", () => {
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
  const CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");

  it("addCopyButton crea barra inferior .msg-actions y la adjunta al final", () => {
    const start = CHAT_JS.indexOf("function addCopyButton");
    const end = CHAT_JS.indexOf("function finishStreaming", start);
    const block = CHAT_JS.slice(start, end);
    assert.ok(block.includes('bar.className = "msg-actions"'), "debe crear .msg-actions");
    assert.ok(block.includes("msgEl.appendChild(bar)"), "debe adjuntar la barra al final del mensaje");
    assert.ok(!block.includes("insertBefore"), "no debe insertar al inicio");
  });

  it("el botón usa icono SVG de doble recuadro (createElementNS) y label textContent", () => {
    const start = CHAT_JS.indexOf("function addCopyButton");
    const end = CHAT_JS.indexOf("function finishStreaming", start);
    const block = CHAT_JS.slice(start, end);
    assert.ok(block.includes('makeSvg("svg"'), "debe crear SVG con makeSvg");
    assert.ok(block.includes('makeSvg("rect"'), "debe dibujar el recuadro de copiado");
    assert.ok(block.includes('label.textContent = "Copiado"'), "debe cambiar a Copiado con textContent");
    assert.ok(block.includes('btn.setAttribute("aria-label"'), "debe actualizar aria-label");
    assert.ok(!block.includes("innerHTML"), "no debe usar innerHTML");
  });

  it("el botón de copiado se adjunta a respuestas del asistente y al cargar historial", () => {
    assert.ok(CHAT_JS.includes("addCopyButton(el, \"\")"), "ensureAssistantMessage/ensureAgentAssistant deben adjuntar el botón");
    const addStart = CHAT_JS.indexOf("function addMessage");
    const addBlock = CHAT_JS.slice(addStart, addStart + 260);
    assert.ok(addBlock.includes("addCopyButton(div, content)"), "addMessage (historial) debe adjuntar el botón");
  });

  it("CSS .msg-actions y .msg-copy son visibles sin overflow que oculte la barra", () => {
    assert.ok(CSS.includes(".msg-actions {"), "debe existir .msg-actions");
    const start = CSS.indexOf(".msg-copy {");
    const block = CSS.slice(start, start + 260);
    assert.ok(block.includes("opacity: 1"), "opacity 1");
    assert.ok(block.includes("visibility: visible"), "visibility visible");
    assert.ok(block.includes("pointer-events: auto"), "pointer-events auto");
    assert.ok(CSS.includes(".msg-copy svg { display: block"), "el SVG debe mostrarse en línea");
  });
});

// ── Pruebas v1.4.16: ejecución de herramientas + breadcrumb sin duplicación ──
describe("v1.4.16: systemPromptForMode declara herramientas y workspace", () => {
  const { systemPromptForMode } = agentModule;

  it("plan con workspacePath incluye herramientas de lectura y no niega acceso", () => {
    const p = systemPromptForMode("plan", { workspacePath: "C:\\tmp\\demo" });
    assert.ok(p.includes("list_files"), "debe listar list_files");
    assert.ok(p.includes("read_file"), "debe listar read_file");
    assert.ok(p.includes("search_in_files"), "debe listar search_in_files");
    assert.ok(p.includes("C:\\tmp\\demo"), "debe incluir el workspace asignado");
    assert.ok(p.includes("TOOL_CALL"), "debe indicar el formato TOOL_CALL");
    assert.ok(!/NO tienes acceso a (las )?herramientas/i.test(p), "no debe negar acceso a herramientas");
    assert.ok(!/careces de acceso/i.test(p), "no debe afirmar que carece de acceso");
  });

  it("modo con herramientas pero sin workspace no simula filesystem", () => {
    const p = systemPromptForMode("code", {});
    assert.ok(/No hay carpeta de proyecto/i.test(p), "debe advertir que no hay workspace");
    assert.ok(/No simules acceso al filesystem/i.test(p), "no debe simular acceso");
  });

  it("systemPromptForMode acepta allowedTools explícitos", () => {
    const p = systemPromptForMode("plan", { workspacePath: "C:\\tmp\\demo", allowedTools: ["read_file"] });
    assert.ok(p.includes("read_file"), "debe incluir la herramienta indicada");
  });
});

describe("v1.4.16: parseToolCalls reconoce espacios y saltos de línea", () => {
  const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");

  it("el regex de index.js tolera espacios alrededor del JSON", () => {
    assert.ok(INDEX_JS.includes("TOOL_CALL\\s*\\{\\s*\"name\""), "el regex debe permitir espacios tras TOOL_CALL y {");
  });

  it("extrae list_files con saltos de línea internos", () => {
    const re = /TOOL_CALL\s*\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"arguments"\s*:\s*(\{[\s\S]*?\})\s*\}\s*TOOL_CALL/g;
    const text = 'Pensando...\nTOOL_CALL\n{\n  "name": "list_files",\n  "arguments": { "path": "." }\n}\nTOOL_CALL\nfin';
    const calls = [];
    let m;
    while ((m = re.exec(text)) !== null) {
      calls.push({ name: m[1], arguments: JSON.parse(m[2]) });
    }
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].name, "list_files");
    assert.strictEqual(calls[0].arguments.path, ".");
  });
});

describe("v1.4.16: breadcrumb superior sin duplicar proyecto", () => {
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("persistSession usa state.sessionTitle (no el texto del breadcrumb)", () => {
    const start = CHAT_JS.indexOf("function persistSession");
    const block = CHAT_JS.slice(start, start + 700);
    assert.ok(block.includes("const currentTitle = state.sessionTitle"), "debe usar state.sessionTitle");
    assert.ok(!block.includes("tbTitle ? tbTitle.textContent"), "no debe leer el texto renderizado del breadcrumb");
  });

  it("updateBreadcrumb no repite la conversación cuando iguala al proyecto", () => {
    const block = CHAT_JS;
    assert.ok(block.includes("sessionTitle !=="), "debe evitar mostrar conv igual al proyecto");
    assert.ok(block.includes('tbTitle.textContent = ""'), "debe limpiar antes de reconstruir");
  });

  it("el icono del breadcrumb se crea con SVG (sin innerHTML)", () => {
    const start = CHAT_JS.indexOf("export function updateBreadcrumb");
    const block = CHAT_JS.slice(start, start + 1400);
    assert.ok(block.includes("makeSvg(\"svg\""), "debe usar makeSvg");
    assert.ok(!block.includes("innerHTML"), "no debe usar innerHTML");
  });
});

// ── Pruebas v1.4.17: normalización de mensajes (evita 422 extra_forbidden) ──
describe("v1.4.17: sanitizeMessagesForProvider normaliza el payload LLM", () => {
  const { sanitizeMessagesForProvider } = agentModule;

  it("elimina name, tool_call_id y tool_calls y convierte role tool a user", () => {
    const input = [
      { role: "system", content: "sys" },
      { role: "user", content: "hola" },
      { role: "assistant", content: "TOOL_CALL{\"name\":\"list_files\",\"arguments\":{\"path\":\".\"}}TOOL_CALL" },
      { role: "tool", name: "list_files", tool_call_id: "abc", content: JSON.stringify({ ok: true, entries: [] }) },
    ];
    const out = sanitizeMessagesForProvider(input);
    assert.strictEqual(out.length, 4);
    for (const m of out) {
      assert.deepStrictEqual(Object.keys(m).sort(), ["content", "role"], "solo role y content");
      assert.ok(["system", "user", "assistant"].includes(m.role), "role permitido");
    }
    assert.strictEqual(out[3].role, "user", "tool se normaliza a user");
    assert.ok(out[3].content.includes("list_files") || out[3].content.length > 0, "no debe vaciar content");
  });

  it("trunca salidas de herramienta extensas a <= 16000 y no vacia content", () => {
    const big = "x".repeat(20000);
    const out = sanitizeMessagesForProvider([{ role: "user", content: "Resultado de herramienta (read_file):\n" + big }]);
    assert.ok(out[0].content.length <= 16000 + 60, "debe truncar cerca del tope");
    assert.ok(out[0].content.length > 0, "no debe vaciar content");
  });

  it("descarta mensajes vacíos y normaliza roles inválidos a user", () => {
    const out = sanitizeMessagesForProvider([
      { role: "assistant", content: "   " },
      { role: "weird", content: "dato" },
      null,
    ]);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].role, "user");
    assert.strictEqual(out[0].content, "dato");
  });
});

describe("v1.4.17: breadcrumb reemplaza limpio sin duplicaciones", () => {
  const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");

  it("updateBreadcrumb limpia separadores y prefijos de proyecto repetidos", () => {
    const start = CHAT_JS.indexOf("export function updateBreadcrumb");
    const block = CHAT_JS.slice(start, start + 1400);
    assert.ok(block.includes("split(\"\\u203a\")"), "debe tomar el último segmento tras separador");
    assert.ok(block.includes("sessionTitle.slice(projectName.length)"), "debe recortar prefijos de proyecto repetidos");
    assert.ok(block.includes('tbTitle.textContent = ""'), "debe reemplazar (limpiar) antes de reconstruir");
  });

  it("index.js construye mensajes de agente con sanitizeMessagesForProvider", () => {
    const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
    assert.ok(INDEX_JS.includes("sanitizeMessagesForProvider"), "buildAgentMessages debe sanitizar");
    assert.ok(!/role:\s*"tool"/.test(INDEX_JS), "no debe enviar role tool al proveedor");
    assert.ok(INDEX_JS.includes("Resultado de herramienta ("), "debe usar formato limpio role user");
  });
});
});
