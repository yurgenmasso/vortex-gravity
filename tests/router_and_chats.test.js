// tests/router_and_chats.test.js
// Pruebas unitarias y de integridad para Auto-Free Cloud Router, Preload, DOM,
// Seguridad de Claves, Markdown XSS y UI de VORTEX Gravity.
// Ejecutar con: npm test

import assert from "node:assert";
import { describe, it, afterEach, after } from "node:test";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

let mockNow = Date.now();
const realNow = Date.now;
globalThis.Date.now = () => mockNow;
function advanceMs(ms) { mockNow += ms; }
function resetTime() { mockNow = realNow(); }

const fr = await import("../src/main/freeRouter.js");
const freeRouter = fr.default || fr;
const pa = await import("../src/main/providerAdapter.js");
const providerAdapter = pa.default || pa;
const ag = await import("../src/main/agent.js");
const agentModule = ag.default || ag;
const md = await import("../src/renderer/markdown.js");
const { renderInline } = md;

const PRELOAD = readFileSync(path.join(ROOT, "src", "preload", "index.js"), "utf8");
const APP_JS = readFileSync(path.join(ROOT, "src", "renderer", "app.js"), "utf8");
const CHAT_JS = readFileSync(path.join(ROOT, "src", "renderer", "chat.js"), "utf8");
const TABS_JS = readFileSync(path.join(ROOT, "src", "renderer", "tabs.js"), "utf8");
const SETTINGS_JS = readFileSync(path.join(ROOT, "src", "renderer", "settings.js"), "utf8");
const INDEX_JS = readFileSync(path.join(ROOT, "src", "main", "index.js"), "utf8");
const INDEX_HTML = readFileSync(path.join(ROOT, "src", "renderer", "index.html"), "utf8");
const STYLES_CSS = readFileSync(path.join(ROOT, "src", "renderer", "styles.css"), "utf8");

function resetRouterState() {
  freeRouter.resetCircuitBreaker();
  resetTime();
}

function ogApiMethodsExposed() {
  const exposed = new Set();
  const topMatches = PRELOAD.match(/([a-zA-Z]+):\s*\{/g);
  if (topMatches) topMatches.forEach((m) => exposed.add(m.replace(": {", "").trim()));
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

function makeConfig(models) {
  return { theme: "claro", activeModelId: null, models: models || [], sessions: [], workspaces: [] };
}

// ============================================================================
// 1. ROUTER CLOUD FREE DETERMINISTA Y CIRCUIT BREAKER
// ============================================================================
describe("freeRouter: orden determinista Cloud Free, cooldown y AUTH_ERROR", () => {
  afterEach(() => resetRouterState());

  it("prioridad determinista exacta: cerebras -> gemini -> openrouter -> mistral -> groq -> sambanova", () => {
    assert.deepStrictEqual(
      [...freeRouter.PROVIDER_PRIORITY],
      ["cerebras", "gemini", "openrouter", "mistral", "groq", "sambanova"]
    );
  });

  it("devuelve NO_FREE_KEYS_CONFIGURED sin llaves configuradas", () => {
    resetRouterState();
    const sel = freeRouter.selectFreeModel(makeConfig([]));
    assert.strictEqual(sel.error, "NO_FREE_KEYS_CONFIGURED");
  });

  it("selecciona Cerebras primero cuando hay múltiples proveedores configurados (sin aleatoriedad)", () => {
    resetRouterState();
    const cfg = makeConfig([
      { id: "groq", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_1", activeModel: "openai/gpt-oss-120b" },
      { id: "openrouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-1", activeModel: "openrouter/free" },
      { id: "cerebras", provider: "cerebras", baseUrl: "https://api.cerebras.ai/v1", apiKey: "csk-1", activeModel: "qwen-3.8-27b" },
    ]);
    for (let i = 0; i < 10; i++) {
      const sel = freeRouter.selectFreeModel(cfg);
      assert.strictEqual(sel.model.provider, "cerebras");
      assert.strictEqual(sel.model.modelId, "qwen-3.8-27b");
    }
  });

  it("salta proveedor con AUTH_ERROR (401/403) hasta que el usuario actualice la clave", () => {
    resetRouterState();
    const cfg = makeConfig([
      { id: "cerebras", provider: "cerebras", baseUrl: "https://api.cerebras.ai/v1", apiKey: "csk-bad", activeModel: "qwen-3.8-27b" },
      { id: "openrouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-ok", activeModel: "openrouter/free" },
    ]);
    freeRouter.markAuthError("cerebras", 401, "Invalid API key");
    assert.strictEqual(freeRouter.selectFreeModel(cfg).model.provider, "openrouter");

    freeRouter.clearAuthError("cerebras");
    assert.strictEqual(freeRouter.selectFreeModel(cfg).model.provider, "cerebras");
  });

  it("getProvidersHealth reporta Sin clave, Listo, Enfriamiento 429 (Xs), Error Auth y Activo", () => {
    resetRouterState();
    const cfg = makeConfig([
      { id: "cerebras", provider: "cerebras", baseUrl: "https://api.cerebras.ai/v1", apiKey: "csk-123456", activeModel: "qwen-3.8-27b" },
      { id: "gemini", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "AIza987654", activeModel: "gemini-helium" },
      { id: "openrouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-abcdef", activeModel: "openrouter/free" },
    ]);
    freeRouter.markCoolDown("cerebras", 45000);
    freeRouter.markAuthError("gemini", 401, "unauthorized");

    const health = freeRouter.getProvidersHealth(cfg);
    assert.strictEqual(health.length, 6);
    const byId = Object.fromEntries(health.map((h) => [h.id, h]));

    assert.strictEqual(byId.cerebras.state, "COOLDOWN");
    assert.ok(byId.cerebras.label.includes("Enfriamiento 429"));
    assert.strictEqual(byId.gemini.state, "AUTH_ERROR");
    assert.strictEqual(byId.gemini.label, "Error Auth");
    assert.strictEqual(byId.openrouter.state, "READY");
    assert.strictEqual(byId.openrouter.label, "Listo");
    assert.strictEqual(byId.openrouter.keyLast4, "cdef");
    assert.strictEqual(byId.groq.state, "NO_KEY");
    assert.strictEqual(byId.groq.label, "Sin clave");
  });

  it("clasificación de modelos gratuitos e invariante $0", () => {
    assert.strictEqual(freeRouter.isFreeModel({ id: "openrouter/free", pricing: { prompt: "0", completion: "0" } }), true);
    assert.strictEqual(freeRouter.isFreeModel({ id: "deepseek/deepseek-chat:free", pricing: { prompt: "1", completion: "1" } }), true);
    assert.strictEqual(freeRouter.isFreeModel({ id: "openai/gpt-4o", pricing: { prompt: "0.005", completion: "0.015" } }), false);
    assert.strictEqual(freeRouter.estimateTokens("Hola mundo"), 3);
  });

  it("joinApiUrl preserva el path completo en todos los proveedores", () => {
    assert.strictEqual(providerAdapter.joinApiUrl("https://api.groq.com/openai/v1", "models"), "https://api.groq.com/openai/v1/models");
    assert.strictEqual(providerAdapter.joinApiUrl("https://api.groq.com/openai/v1/", "chat/completions"), "https://api.groq.com/openai/v1/chat/completions");
    assert.strictEqual(providerAdapter.joinApiUrl("https://openrouter.ai/api/v1", "chat/completions"), "https://openrouter.ai/api/v1/chat/completions");
    assert.strictEqual(providerAdapter.joinApiUrl("https://generativelanguage.googleapis.com/v1beta/openai/", "chat/completions"), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    assert.strictEqual(providerAdapter.joinApiUrl("https://api.cerebras.ai/v1", "chat/completions"), "https://api.cerebras.ai/v1/chat/completions");
    assert.strictEqual(providerAdapter.joinApiUrl("https://api.mistral.ai/v1", "chat/completions"), "https://api.mistral.ai/v1/chat/completions");
    assert.strictEqual(providerAdapter.joinApiUrl("https://api.sambanova.ai/v1", "chat/completions"), "https://api.sambanova.ai/v1/chat/completions");
  });
});

// ============================================================================
// 2. SEGURIDAD DE CLAVES EN MAIN PROCESS (safeStorage + CERO EXPOSICIÓN)
// ============================================================================
describe("security: safeStorage intacto y cero exposición de API keys al renderer", () => {
  it("main/index.js usa safeStorage.encryptString y safeStorage.decryptString", () => {
    assert.ok(INDEX_JS.includes("safeStorage.encryptString"));
    assert.ok(INDEX_JS.includes("safeStorage.decryptString"));
  });

  it("config:get elimina apiKey y apiKeyEncrypted antes de devolver al renderer", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("config:get"');
    const block = INDEX_JS.slice(start, start + 700);
    assert.ok(block.includes("delete m.apiKey;"));
    assert.ok(block.includes("delete m.apiKeyEncrypted;"));
  });

  it("free:select NUNCA devuelve apiKey al renderer", () => {
    const start = INDEX_JS.indexOf('ipcMain.handle("free:select"');
    const block = INDEX_JS.slice(start, start + 500);
    assert.ok(!block.includes("apiKey:"), "free:select no debe exponer apiKey");
  });

  it("main/index.js nunca envía sel.model.id con prefijo al proveedor", () => {
    assert.ok(!INDEX_JS.includes("resolvedModel = sel.model.id"), "no debe usar sel.model.id con prefijo");
    assert.ok(!INDEX_JS.includes('new URL("/models",'), "no debe truncar path base en /models");
  });
});

// ============================================================================
// 3. MODOS AGÉNTICOS Y ENFORCEMENT DE HERRAMIENTAS
// ============================================================================
describe("agent: 3 modos (architect, code, debug), MAX_ITERATIONS=15 y permisos", () => {
  const { AGENT_MODES, getModeConfig, isToolAllowed, isReadOnlyTool, MAX_ITERATIONS } = agentModule;

  it("MAX_ITERATIONS es 15 y AGENT_MODES es inmutable con architect, code, debug", () => {
    assert.strictEqual(MAX_ITERATIONS, 15);
    assert.ok(Object.isFrozen(AGENT_MODES));
    assert.deepStrictEqual(Object.keys(AGENT_MODES).sort(), ["architect", "code", "debug"]);
    assert.strictEqual(getModeConfig("hacker"), null);
  });

  it("architect es estrictamente de solo lectura + attempt_completion", () => {
    assert.strictEqual(isToolAllowed("architect", "list_files"), true);
    assert.strictEqual(isToolAllowed("architect", "read_file"), true);
    assert.strictEqual(isToolAllowed("architect", "search_in_files"), true);
    assert.strictEqual(isToolAllowed("architect", "attempt_completion"), true);
    assert.strictEqual(isToolAllowed("architect", "write_file"), false);
    assert.strictEqual(isToolAllowed("architect", "edit_file_block"), false);
    assert.strictEqual(isToolAllowed("architect", "run_command"), false);
  });

  it("code y debug habilitan edición verificada y comandos con compuerta", () => {
    for (const mode of ["code", "debug"]) {
      assert.strictEqual(isToolAllowed(mode, "write_file"), true);
      assert.strictEqual(isToolAllowed(mode, "edit_file_block"), true);
      assert.strictEqual(isToolAllowed(mode, "run_command"), true);
      assert.strictEqual(isToolAllowed(mode, "attempt_completion"), true);
    }
    assert.strictEqual(isReadOnlyTool("list_files"), true);
    assert.strictEqual(isReadOnlyTool("write_file"), false);
    assert.strictEqual(isReadOnlyTool("edit_file_block"), false);
    assert.strictEqual(isReadOnlyTool("run_command"), false);
  });

  it("sanitizeMessagesForProvider elimina campos extra y normaliza role tool a user", () => {
    const out = agentModule.sanitizeMessagesForProvider([
      { role: "system", content: "sys" },
      { role: "tool", name: "read_file", tool_call_id: "1", content: "resultado" },
      { role: "assistant", content: "   " },
    ]);
    assert.strictEqual(out.length, 2);
    assert.deepStrictEqual(Object.keys(out[1]).sort(), ["content", "role"]);
    assert.strictEqual(out[1].role, "user");
  });
});

// ============================================================================
// 4. PRELOAD PARITY, ES MODULE INTEGRITY & DOM ID INTEGRITY
// ============================================================================
describe("preload: paridad estática ogApi (app, chat, tabs, settings)", () => {
  it("todos los métodos ogApi invocados en renderer están expuestos en preload", () => {
    const exposed = ogApiMethodsExposed();
    const missing = [];
    for (const src of [APP_JS, CHAT_JS, TABS_JS, SETTINGS_JS]) {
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

  it("preload pasa objeto { id, approved } en agentConfirm y { id, plan } en agentApprove", () => {
    assert.ok(PRELOAD.includes('ipcRenderer.invoke("chat:agent:confirm", { id, approved })'));
    assert.ok(PRELOAD.includes('ipcRenderer.invoke("chat:agent:approve", { id, plan })'));
  });
});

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

  function getExportedNames(source) {
    const names = new Set();
    for (const m of source.matchAll(/export\s*\{([^}]*)\}/g)) {
      for (const part of m[1].split(",")) {
        const n = part.trim().split(/\s+as\s+/)[0].trim();
        if (n) names.add(n);
      }
    }
    for (const m of source.matchAll(/export\s+(?:function|const|let|var|class|async\s+function)\s+(\w+)/g)) {
      names.add(m[1]);
    }
    return names;
  }

  it("every imported module file exists and exports every named import", () => {
    const missing = [];
    for (const file of rendererJsFiles) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s+['"](\.[^'"]+\.js)['"]/g)) {
        const imported = m[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
        const rel = m[2];
        const resolved = path.resolve(path.dirname(file), rel);
        if (!existsSync(resolved)) {
          missing.push(`${path.basename(file)} imports missing ${rel}`);
          continue;
        }
        const exported = getExportedNames(readFileSync(resolved, "utf8"));
        for (const name of imported) {
          if (!exported.has(name)) missing.push(`${path.basename(file)} imports ${name} from ${rel} (not exported)`);
        }
      }
    }
    assert.strictEqual(missing.length, 0, missing.join(", "));
  });
});

describe("renderer: DOM id integrity (index.html vs renderer JS)", () => {
  const htmlIds = new Set();
  for (const m of INDEX_HTML.matchAll(/id\s*=\s*["']([^"']+)["']/g)) htmlIds.add(m[1]);

  const dynamicIds = new Set(["billing-modal", "popover-mode", "popover-model", "popover-permissions"]);
  const isDynamicId = (id) => /^terminal-(path|output|input|clear)-terminal-\d+$/.test(id) || dynamicIds.has(id);

  it("every getElementById / querySelector('#..') target exists in index.html or is dynamic", () => {
    const files = [
      path.join(ROOT, "src", "renderer", "app.js"),
      path.join(ROOT, "src", "renderer", "chat.js"),
      path.join(ROOT, "src", "renderer", "tabs.js"),
      path.join(ROOT, "src", "renderer", "settings.js"),
    ];
    const missing = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/document\.getElementById\(\s*['"]([^"']+)['"]\s*\)/g)) {
        if (!htmlIds.has(m[1]) && !isDynamicId(m[1])) missing.push(`${path.basename(file)} -> #${m[1]}`);
      }
      for (const m of source.matchAll(/document\.querySelector\(\s*['"]#([^"']+)['"]\s*\)/g)) {
        if (!htmlIds.has(m[1]) && !isDynamicId(m[1])) missing.push(`${path.basename(file)} -> #${m[1]}`);
      }
    }
    assert.strictEqual(missing.length, 0, `Missing DOM ids: ${missing.join(", ")}`);
  });
});

// ============================================================================
// 5. UI DIAGNÓSTICO, MARKDOWN XSS Y REGRESIONES DE SEGURIDAD
// ============================================================================
describe("UI Fase 3: panel Auto-Free & Salud, telemetría, botón Detener y XSS", () => {
  it("settings.js incluye los 6 proveedores Cloud Free, Ping y Probar cascada Auto-Free", () => {
    for (const prov of ["cerebras", "gemini", "openrouter", "mistral", "groq", "sambanova"]) {
      assert.ok(SETTINGS_JS.includes(`"${prov}"`), `settings.js debe incluir ${prov}`);
    }
    assert.ok(SETTINGS_JS.includes("Probar conexión (Ping)"));
    assert.ok(SETTINGS_JS.includes("Probar cascada Auto-Free"));
    assert.ok(SETTINGS_JS.includes("ogApi.free.health"));
    assert.ok(SETTINGS_JS.includes("ogApi.free.ping"));
    assert.ok(SETTINGS_JS.includes("ogApi.free.testCascade"));
  });

  it("chat.js soporta Architect/Code/Debug, botón Detener (abort), badge de telemetría y diffs seguros", () => {
    assert.ok(CHAT_JS.includes('key: "Architect"'));
    assert.ok(CHAT_JS.includes('key: "Code"'));
    assert.ok(CHAT_JS.includes('key: "Debug"'));
    assert.ok(CHAT_JS.includes("stopGeneration"));
    assert.ok(CHAT_JS.includes("ogApi.chat.abort"));
    assert.ok(CHAT_JS.includes("attachTelemetryBadge"));
    assert.ok(CHAT_JS.includes("renderDiffElement"));
  });

  it("markdown sanitiza etiquetas peligrosas y esquemas inseguros", () => {
    assert.ok(!/<script/i.test(renderInline("<script>alert(1)</script>")));
    assert.ok(!/<[^>]*onerror\s*=/i.test(renderInline('<img src=x onerror=alert(1)>')));
    assert.ok(!renderInline("[x](javascript:alert(1))").includes("javascript:"));
    assert.ok(renderInline("[web](https://example.com)").includes('rel="noopener noreferrer"'));
  });

  it("defensas de proceso principal (uncaughtException, unhandledRejection, git diff '--', approvalMode)", () => {
    assert.ok(INDEX_JS.includes('process.on("uncaughtException"'));
    assert.ok(INDEX_JS.includes('process.on("unhandledRejection"'));
    assert.ok(/execFileSync\("git",\s*\["diff"\s*,\s*"--",\s*filePath\]/.test(INDEX_JS));
    assert.ok(INDEX_JS.includes("approvalMode inválido"));
    assert.ok(STYLES_CSS.includes(".msg-telemetry-badge"));
    assert.ok(STYLES_CSS.includes(".tool-diff-add"));
  });
});

// ── Compatibilidad createRequire ──
const require = createRequire(import.meta.url);
const agentCjs = require("../src/main/agent.js");
describe("security: resolveSafe anti-path traversal (CJS)", () => {
  const ws = "C:\\Users\\USER\\Desktop\\vortex-open-gravity\\proyecto";
  it("bloquea traversal y permite rutas internas legítimas", () => {
    assert.strictEqual(agentCjs.resolveSafe(ws, "../../etc/passwd").ok, false);
    assert.strictEqual(agentCjs.resolveSafe(ws, "..\\.env").ok, false);
    assert.strictEqual(agentCjs.resolveSafe(ws, "src\\file.txt").ok, true);
    assert.strictEqual(agentCjs.resolveSafe(ws, ".").ok, true);
  });
});

after(() => {
  globalThis.Date.now = realNow;
});
