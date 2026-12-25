// tests/agent_security.test.js
// Pruebas deterministas de sanitización de 6 proveedores, cascada failover Auto-Free,
// blindaje CWE-22 (path traversal + secretos) y ciclo agéntico ReAct con herramientas.
// Ejecutar con: npm test

import assert from "node:assert";
import { describe, it, beforeEach, afterEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const paMod = await import("../src/main/providerAdapter.js");
const providerAdapter = paMod.default || paMod;

const frMod = await import("../src/main/freeRouter.js");
const freeRouter = frMod.default || frMod;

const agMod = await import("../src/main/agent.js");
const agent = agMod.default || agMod;

function makeFullCloudConfig() {
  return {
    theme: "claro",
    activeModelId: null,
    models: [
      { id: "cerebras", name: "Cerebras", provider: "cerebras", baseUrl: "https://api.cerebras.ai/v1", apiKey: "csk-test-cerebras-secret-1111", activeModel: "qwen-3.8-27b" },
      { id: "gemini", name: "Gemini", provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", apiKey: "AIzaSyTestGeminiSecret2222", activeModel: "gemini-helium" },
      { id: "openrouter", name: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-v1-test-openrouter-3333", activeModel: "openrouter/free" },
      { id: "mistral", name: "Mistral", provider: "mistral", baseUrl: "https://api.mistral.ai/v1", apiKey: "sk-mistral-secret-4444", activeModel: "mistral-small-latest" },
      { id: "groq", name: "Groq", provider: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk_testGroqSecret5555", activeModel: "openai/gpt-oss-120b" },
      { id: "sambanova", name: "SambaNova", provider: "sambanova", baseUrl: "https://api.sambanova.ai/v1", apiKey: "sk-sambanova-secret-6666", activeModel: "gemma-4-31B-it" },
    ],
    sessions: [],
    workspaces: [],
  };
}

function makeJsonResponse(status, bodyObj, headersObj = {}) {
  const hdrs = new Map(Object.entries(headersObj).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k) => hdrs.get(String(k).toLowerCase()) || null,
    },
    json: async () => bodyObj,
    text: async () => (typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj)),
  };
}

// ============================================================================
// 1. URL JOIN & ANTI-SSRF WHITELIST (6 CLOUD FREE HOSTS)
// ============================================================================
describe("Fase 1: construcción segura de URLs (Groq /openai/v1/models) y whitelist SSRF", () => {
  it("preserva el path completo en https://api.groq.com/openai/v1/models", () => {
    assert.strictEqual(
      providerAdapter.joinApiUrl("https://api.groq.com/openai/v1", "models"),
      "https://api.groq.com/openai/v1/models"
    );
    assert.strictEqual(
      providerAdapter.joinApiUrl("https://api.groq.com/openai/v1/", "/models"),
      "https://api.groq.com/openai/v1/models"
    );
  });

  it("fetchGroqModels consulta exactamente https://api.groq.com/openai/v1/models y filtra Whisper/TTS/guardrails", async () => {
    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(String(url));
      return makeJsonResponse(200, {
        data: [
          { id: "whisper-large-v3-turbo" },
          { id: "playai-tts" },
          { id: "llama-guard-3-8b" },
          { id: "openai/gpt-oss-20b" },
          { id: "openai/gpt-oss-120b" },
          { id: "qwen/qwen3.8-27b" },
        ],
      });
    };

    const models = await freeRouter.fetchGroqModels("https://api.groq.com/openai/v1", "gsk_test", mockFetch);
    assert.deepStrictEqual(requestedUrls, ["https://api.groq.com/openai/v1/models"]);
    const ids = models.map((m) => m.id);
    assert.deepStrictEqual(ids, ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"]);
  });

  it("ALLOWED_HOSTS acepta exclusivamente los 6 hosts HTTPS Cloud Free", () => {
    const allowed = [
      "https://openrouter.ai/api/v1/chat/completions",
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      "https://api.cerebras.ai/v1/chat/completions",
      "https://api.groq.com/openai/v1/chat/completions",
      "https://api.mistral.ai/v1/chat/completions",
      "https://api.sambanova.ai/v1/chat/completions",
    ];
    for (const u of allowed) {
      assert.strictEqual(freeRouter.isAllowedHost(u), true, `Debe aceptar ${u}`);
    }
    const blocked = [
      "http://openrouter.ai/api/v1/chat/completions",
      "http://127.0.0.1:11434/v1/chat/completions",
      "http://127.0.0.1:9000/gateway/ai/v1/chat/completions",
      "https://evil.example.com/v1/chat/completions",
      "http://169.254.169.254/latest/meta-data/",
    ];
    for (const u of blocked) {
      assert.strictEqual(freeRouter.isAllowedHost(u), false, `Debe rechazar ${u}`);
    }
  });
});

// ============================================================================
// 2. SANITIZACIÓN ESTRICTA DE PAYLOAD PARA LOS 6 PROVEEDORES
// ============================================================================
describe("Fase 1: sanitización de payload por cada uno de los 6 proveedores", () => {
  const dirtyPayload = {
    model: "openrouter::deepseek/deepseek-chat:free",
    messages: [
      { role: "system", content: "sys", name: "sys_name" },
      { role: "user", content: "hola", name: "alice" },
    ],
    stream: false,
    temperature: 0.5,
    max_tokens: 1024,
    n: 3,
    logprobs: true,
    top_logprobs: 5,
    logit_bias: { 123: 1 },
    tool_stream: true,
    reasoning_effort: "minimal",
    presence_penalty: 0.7,
    frequency_penalty: 0.4,
    response_format: { type: "json_object" },
    tools: [{ type: "function", function: { name: "list_files", parameters: { type: "object", properties: {} } } }],
    store: true,
    metadata: { a: 1 },
  };

  it("openrouter: remueve prefijo ::, aplica modelo default openrouter/free y agrega headers HTTP-Referer / X-Title", () => {
    const p = providerAdapter.sanitizePayloadForProvider("openrouter", { ...dirtyPayload, model: "" });
    assert.strictEqual(p.model, "openrouter/free");
    assert.strictEqual(p.tool_stream, undefined);

    const p2 = providerAdapter.sanitizePayloadForProvider("openrouter", { ...dirtyPayload, model: "openrouter::qwen/qwen3:free" });
    assert.strictEqual(p2.model, "qwen/qwen3:free");
    assert.ok(!p2.model.includes("::"));

    const headers = providerAdapter.buildProviderHeaders("openrouter", "sk-or-123");
    assert.strictEqual(headers["HTTP-Referer"], "https://vortexcore.space");
    assert.strictEqual(headers["X-Title"], "VORTEX Gravity");
  });

  it("cerebras: fuerza n=1, omite tool_stream y NUNCA envía response_format cuando tools está presente", () => {
    const p = providerAdapter.sanitizePayloadForProvider("cerebras", { ...dirtyPayload, model: "cerebras::qwen-3.8-27b" });
    assert.strictEqual(p.model, "qwen-3.8-27b");
    assert.strictEqual(p.n, 1);
    assert.strictEqual(p.tool_stream, undefined);
    assert.strictEqual(p.response_format, undefined);
    assert.ok(Array.isArray(p.tools) && p.tools.length === 1);

    const pNoTools = providerAdapter.sanitizePayloadForProvider("cerebras", { ...dirtyPayload, model: "gpt-oss-120b", tools: [] });
    assert.deepStrictEqual(pNoTools.response_format, { type: "json_object" });
  });

  it("gemini: conserva modelId exacto y elimina reasoning_effort salvo en gemini-helium", () => {
    const pFlash = providerAdapter.sanitizePayloadForProvider("gemini", { ...dirtyPayload, model: "gemini::gemini-3.8-flash" });
    assert.strictEqual(pFlash.model, "gemini-3.8-flash");
    assert.strictEqual(pFlash.reasoning_effort, undefined);

    const pHelium = providerAdapter.sanitizePayloadForProvider("gemini", { ...dirtyPayload, model: "gemini-helium", reasoning_effort: "minimal" });
    assert.strictEqual(pHelium.model, "gemini-helium");
    assert.strictEqual(pHelium.reasoning_effort, "minimal");
  });

  it("groq: elimina obligatoriamente logprobs, logit_bias, top_logprobs y messages[].name; fuerza n=1", () => {
    const p = providerAdapter.sanitizePayloadForProvider("groq", { ...dirtyPayload, model: "groq::openai/gpt-oss-120b" });
    assert.strictEqual(p.model, "openai/gpt-oss-120b");
    assert.strictEqual(p.n, 1);
    assert.strictEqual(p.logprobs, undefined);
    assert.strictEqual(p.logit_bias, undefined);
    assert.strictEqual(p.top_logprobs, undefined);
    assert.strictEqual(p.tool_stream, undefined);
    for (const m of p.messages) {
      assert.strictEqual("name" in m, false, "messages[].name debe eliminarse en Groq");
    }
  });

  it("mistral: usa mistral-small-latest por defecto y limpia parámetros no soportados", () => {
    const p = providerAdapter.sanitizePayloadForProvider("mistral", { ...dirtyPayload, model: "" });
    assert.strictEqual(p.model, "mistral-small-latest");
    assert.strictEqual(p.logprobs, undefined);
    assert.strictEqual(p.tool_stream, undefined);
    assert.strictEqual(p.reasoning_effort, undefined);
  });

  it("sambanova: preserva case-sensitive exacto y nunca envía presence_penalty/frequency_penalty != 0 ni campos no estándar", () => {
    const p = providerAdapter.sanitizePayloadForProvider("sambanova", { ...dirtyPayload, model: "sambanova::gemma-4-31B-it" });
    assert.strictEqual(p.model, "gemma-4-31B-it");
    assert.strictEqual(p.presence_penalty, undefined);
    assert.strictEqual(p.frequency_penalty, undefined);
    assert.strictEqual(p.store, undefined);
    assert.strictEqual(p.metadata, undefined);
    assert.strictEqual(p.tool_stream, undefined);
    assert.strictEqual(p.logprobs, undefined);

    const pZero = providerAdapter.sanitizePayloadForProvider("sambanova", {
      model: "MiniMax-M3.1-Flash",
      messages: [{ role: "user", content: "hi" }],
      presence_penalty: 0,
      frequency_penalty: 0,
    });
    assert.strictEqual(pZero.model, "MiniMax-M3.1-Flash");
    assert.strictEqual(pZero.presence_penalty, 0);
    assert.strictEqual(pZero.frequency_penalty, 0);
  });
});

// ============================================================================
// 3. CASCADA FAILOVER REAL + MODELID PURO + NO_FREE_KEYS_CONFIGURED
// ============================================================================
describe("Fase 1: cascada Auto-Free (429 -> 401 -> 400 -> 500 -> 200 OK) y NO_FREE_KEYS_CONFIGURED", () => {
  beforeEach(() => {
    freeRouter.resetCircuitBreaker();
  });

  it("devuelve NO_FREE_KEYS_CONFIGURED de inmediato sin hacer llamadas HTTP cuando no hay claves", async () => {
    let fetchCalled = false;
    const mockFetch = async () => {
      fetchCalled = true;
      throw new Error("no debe llamarse");
    };
    const emptyCfg = { models: [] };
    const res = await freeRouter.executeAutoFreeTurn(emptyCfg, {
      messages: [{ role: "user", content: "hola" }],
      fetchImpl: mockFetch,
    });
    assert.strictEqual(fetchCalled, false);
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.errorCode, "NO_FREE_KEYS_CONFIGURED");
  });

  it("ejecuta cascada completa: Cerebras(429) -> Gemini(401) -> OpenRouter(400) -> Mistral(500) -> Groq(200 OK) enviando siempre modelId puro", async () => {
    const cfg = makeFullCloudConfig();
    const sentRequests = [];

    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      sentRequests.push({ url: String(url), model: body.model, headers: init.headers });
      assert.ok(!body.model.includes("::"), `body.model no debe llevar prefijo interno: ${body.model}`);

      if (url.includes("api.cerebras.ai")) {
        return makeJsonResponse(429, { error: "rate limit exceeded" }, { "Retry-After": "90" });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        return makeJsonResponse(401, { error: "invalid api key AIzaSyTestGeminiSecret2222" });
      }
      if (url.includes("openrouter.ai")) {
        return makeJsonResponse(400, { error: "bad request for openrouter/free" });
      }
      if (url.includes("api.mistral.ai")) {
        return makeJsonResponse(500, { error: "internal server error" });
      }
      if (url.includes("api.groq.com")) {
        return makeJsonResponse(200, {
          choices: [{ message: { role: "assistant", content: "Respuesta exitosa desde Groq" } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        });
      }
      return makeJsonResponse(503, { error: "unexpected" });
    };

    const res = await freeRouter.executeAutoFreeTurn(cfg, {
      messages: [{ role: "user", content: "Di hola" }],
      stream: false,
      fetchImpl: mockFetch,
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.providerUsed, "groq");
    assert.strictEqual(res.modelUsed, "openai/gpt-oss-120b");
    assert.strictEqual(res.content, "Respuesta exitosa desde Groq");
    assert.strictEqual(res.tokens.total, 20);
    assert.strictEqual(res.failoverTrace.length, 4);

    assert.strictEqual(res.failoverTrace[0].provider, "cerebras");
    assert.strictEqual(res.failoverTrace[0].status, 429);
    assert.strictEqual(res.failoverTrace[0].retryAfterMs, 90000);

    assert.strictEqual(res.failoverTrace[1].provider, "gemini");
    assert.strictEqual(res.failoverTrace[1].status, 401);
    assert.strictEqual(freeRouter.isAuthBlocked("gemini"), true);

    assert.strictEqual(res.failoverTrace[2].provider, "openrouter");
    assert.strictEqual(res.failoverTrace[2].status, 400);

    assert.strictEqual(res.failoverTrace[3].provider, "mistral");
    assert.strictEqual(res.failoverTrace[3].status, 500);

    // Verificar que ningún secreto se filtró en failoverTrace
    const serializedTrace = JSON.stringify(res.failoverTrace);
    assert.ok(!serializedTrace.includes("AIzaSyTestGeminiSecret2222"), "API key no debe aparecer en failoverTrace");
    assert.ok(!serializedTrace.includes("csk-test-cerebras"), "API key no debe aparecer en failoverTrace");
  });
});

// ============================================================================
// 4. BLINDAJE DE RUTAS (CWE-22) Y BLOQUEO DE ARCHIVOS SENSIBLES
// ============================================================================
describe("Fase 2: seguridad de rutas (path traversal + symlinks + bloqueo .env/.pem/.key)", () => {
  let tmpWorkspace;

  beforeEach(() => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "vg-ws-"));
    fs.writeFileSync(path.join(tmpWorkspace, "hello.txt"), "linea 1\nlinea 2\nlinea 3\n", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, ".env"), "SECRET=super-secret-value\n", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, ".env.local"), "TOKEN=abc\n", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, "server.key"), "PRIVATE KEY", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, "cert.pem"), "CERT", "utf8");
  });

  afterEach(() => {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  });

  it("bloquea path traversal ../../etc/passwd y ..\\.env en read_file, write_file y edit_file_block", () => {
    const attacks = ["../../etc/passwd", "..\\.env", "../outside.txt", "C:\\Windows\\System32\\drivers\\etc\\hosts", "\\\\127.0.0.1\\c$\\file.txt"];
    for (const bad of attacks) {
      assert.strictEqual(agent.executeTool("read_file", { path: bad }, tmpWorkspace, "code").ok, false, `read_file debe bloquear ${bad}`);
      assert.strictEqual(agent.executeTool("write_file", { path: bad, content: "x" }, tmpWorkspace, "code").ok, false, `write_file debe bloquear ${bad}`);
      assert.strictEqual(agent.executeTool("edit_file_block", { path: bad, target_block: "a", replacement_block: "b" }, tmpWorkspace, "code").ok, false, `edit_file_block debe bloquear ${bad}`);
    }
  });

  it("bloquea lectura y escritura de .env, .env.local, *.key, *.pem e id_rsa incluso dentro del workspace", () => {
    for (const sensitive of [".env", ".env.local", "server.key", "cert.pem", "id_rsa"]) {
      const r1 = agent.executeTool("read_file", { path: sensitive }, tmpWorkspace, "code");
      assert.strictEqual(r1.ok, false, `read_file debe bloquear ${sensitive}`);
      const r2 = agent.executeTool("write_file", { path: sensitive, content: "hacked" }, tmpWorkspace, "code");
      assert.strictEqual(r2.ok, false, `write_file debe bloquear ${sensitive}`);
    }
  });

  it("edit_file_block reemplaza bloque único con diff y falla ante bloque ausente o ambiguo", () => {
    const okRes = agent.executeTool("edit_file_block", {
      path: "hello.txt",
      target_block: "linea 2",
      replacement_block: "linea 2 editada",
    }, tmpWorkspace, "code");
    assert.strictEqual(okRes.ok, true);
    assert.ok(okRes.diff.includes("-linea 2") && okRes.diff.includes("+linea 2 editada"));

    // Ambiguo
    fs.writeFileSync(path.join(tmpWorkspace, "dup.txt"), "foo\nfoo\n", "utf8");
    const ambig = agent.executeTool("edit_file_block", {
      path: "dup.txt",
      target_block: "foo",
      replacement_block: "bar",
    }, tmpWorkspace, "code");
    assert.strictEqual(ambig.ok, false);
    assert.ok(ambig.error.includes("ambiguo"));

    // Ausente
    const missing = agent.executeTool("edit_file_block", {
      path: "dup.txt",
      target_block: "no_existe",
      replacement_block: "bar",
    }, tmpWorkspace, "code");
    assert.strictEqual(missing.ok, false);
  });

  it("run_command solo omite aprobación para lista blanca estricta de solo lectura sin metacaracteres", () => {
    assert.strictEqual(agent.requiresUserApproval("run_command", { command: "git status" }, true), false);
    assert.strictEqual(agent.requiresUserApproval("run_command", { command: "npm test" }, false), false);
    assert.strictEqual(agent.requiresUserApproval("run_command", { command: "git status && del /f *" }, true), true);
    assert.strictEqual(agent.requiresUserApproval("run_command", { command: "rm -rf ." }, true), true);
  });
});

// ============================================================================
// 5. CICLO AGÉNTICO DE 3 PASOS + LÍMITE DE ITERACIONES + ABORT + DUAL TOOL CALLING
// ============================================================================
describe("Fase 2: orquestador agéntico (3 pasos, límite de iteraciones, AbortController y <tool_call>)", () => {
  let tmpWorkspace;

  beforeEach(() => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "vg-agent-"));
    fs.writeFileSync(path.join(tmpWorkspace, "README.md"), "# Proyecto Demo\nVersion 1.0\n", "utf8");
    fs.mkdirSync(path.join(tmpWorkspace, "node_modules"), { recursive: true });
    fs.writeFileSync(path.join(tmpWorkspace, "node_modules", "ignored.js"), "ignored", "utf8");
  });

  afterEach(() => {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  });

  it("ejecuta ciclo completo de 3 pasos: list_files -> read_file -> attempt_completion (incluyendo soporte <tool_call>)", async () => {
    let turn = 0;
    const toolEvents = [];

    const result = await agent.runAgentLoop({
      messages: [{ role: "user", content: "Inspecciona el proyecto y dime su versión" }],
      mode: "architect",
      workspace: tmpWorkspace,
      maxIterations: 15,
      autoApprove: false,
      onToolCall: (name) => toolEvents.push(name),
      callLLM: async () => {
        turn++;
        if (turn === 1) {
          // Paso 1: tool_calls nativo OpenAI
          return {
            ok: true,
            content: "",
            toolCalls: [{ id: "c1", type: "function", function: { name: "list_files", arguments: JSON.stringify({ path: ".", max_depth: 2 }) } }],
            providerUsed: "cerebras",
            modelUsed: "qwen-3.8-27b",
            latencyMs: 120,
            failoverTrace: [],
          };
        }
        if (turn === 2) {
          // Paso 2: fallback <tool_call>{...}</tool_call>
          return {
            ok: true,
            content: 'Voy a leer el README.\n<tool_call>{"name": "read_file", "arguments": {"path": "README.md", "start_line": 1, "end_line": 5}}</tool_call>',
            toolCalls: [],
            providerUsed: "openrouter",
            modelUsed: "openrouter/free",
            latencyMs: 250,
            failoverTrace: [],
          };
        }
        // Paso 3: attempt_completion
        return {
          ok: true,
          content: "",
          toolCalls: [{ id: "c3", type: "function", function: { name: "attempt_completion", arguments: JSON.stringify({ summary: "Proyecto Demo versión 1.0 verificado." }) } }],
          providerUsed: "cerebras",
          modelUsed: "qwen-3.8-27b",
          latencyMs: 110,
          failoverTrace: [],
        };
      },
    });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.completed, true);
    assert.strictEqual(result.iterations, 3);
    assert.deepStrictEqual(toolEvents, ["list_files", "read_file", "attempt_completion"]);
    assert.ok(result.summary.includes("1.0"));
    // Verifica que list_files ignoró node_modules
    const listEntries = result.steps[0].result.entries.map((e) => e.name);
    assert.ok(listEntries.includes("README.md"));
    assert.ok(!listEntries.includes("node_modules"));
  });

  it("se detiene limpiamente al alcanzar el límite de iteraciones", async () => {
    const result = await agent.runAgentLoop({
      messages: [{ role: "user", content: "bucle infinito" }],
      mode: "architect",
      workspace: tmpWorkspace,
      maxIterations: 3,
      callLLM: async () => ({
        ok: true,
        content: "",
        toolCalls: [{ id: "loop", type: "function", function: { name: "list_files", arguments: '{"path":"."}' } }],
        providerUsed: "cerebras",
        modelUsed: "qwen-3.8-27b",
        latencyMs: 10,
        failoverTrace: [],
      }),
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.errorCode, "MAX_ITERATIONS_REACHED");
    assert.strictEqual(result.iterations, 3);
  });

  it("se detiene inmediatamente al activar AbortController", async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await agent.runAgentLoop({
      messages: [{ role: "user", content: "abortar" }],
      mode: "code",
      workspace: tmpWorkspace,
      signal: controller.signal,
      callLLM: async () => {
        calls++;
        controller.abort();
        return {
          ok: true,
          content: "",
          toolCalls: [{ id: "c1", type: "function", function: { name: "list_files", arguments: '{"path":"."}' } }],
          providerUsed: "cerebras",
          modelUsed: "qwen-3.8-27b",
          latencyMs: 10,
          failoverTrace: [],
        };
      },
    });
    assert.strictEqual(calls, 1);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.aborted, true);
    assert.strictEqual(result.errorCode, "ABORTED");
  });
});

// ============================================================================
// 6. PULIDO v1.5.0 — STREAMING SPACES, LIST_FILES FILTER, APPROVAL GATE & UI
// ============================================================================
describe("Pulido v1.5.0: preservación de espacios en streaming, filtro list_files y compuerta write_file", () => {
  let tmpWorkspace;

  beforeEach(() => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "vg-polish-"));
    fs.mkdirSync(path.join(tmpWorkspace, ".git"), { recursive: true });
    fs.writeFileSync(path.join(tmpWorkspace, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    fs.mkdirSync(path.join(tmpWorkspace, ".firebase"), { recursive: true });
    fs.writeFileSync(path.join(tmpWorkspace, ".firebase", "hosting.cache"), "cache", "utf8");
    fs.mkdirSync(path.join(tmpWorkspace, "node_modules"), { recursive: true });
    fs.mkdirSync(path.join(tmpWorkspace, ".venv"), { recursive: true });
    fs.mkdirSync(path.join(tmpWorkspace, "dist"), { recursive: true });
    fs.mkdirSync(path.join(tmpWorkspace, "build"), { recursive: true });
    fs.writeFileSync(path.join(tmpWorkspace, ".env"), "API_KEY=secret", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, ".env.local"), "API_KEY=secret2", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, "priv.pem"), "PEM", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, "secret.key"), "KEY", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, "id_rsa"), "RSA", "utf8");
    fs.writeFileSync(path.join(tmpWorkspace, "index.js"), "console.log('ok');\n", "utf8");
  });

  afterEach(() => {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  });

  it("concatenar chunks de streaming ['está', ' fuera', ' del ', 'workspace.'] conserva exactamente 'está fuera del workspace.'", async () => {
    const chunks = ["está", " fuera", " del ", "workspace."];
    assert.strictEqual(agent.concatStreamChunks(chunks), "está fuera del workspace.");

    // También verificar vía runAgentLoop.onChunk
    let streamed = "";
    const res = await agent.runAgentLoop({
      messages: [{ role: "user", content: "prueba espacios" }],
      mode: "architect",
      workspace: tmpWorkspace,
      onChunk: (piece) => { streamed += piece; },
      callLLM: async ({ onChunk }) => {
        for (const c of chunks) onChunk({ content: c, role: "assistant", done: false });
        return { ok: true, content: chunks.join(""), toolCalls: [], providerUsed: "gemini", modelUsed: "gemini-helium", latencyMs: 50, failoverTrace: [] };
      },
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(streamed, "está fuera del workspace.");
  });

  it("list_files omite .git, .firebase, node_modules, .venv, dist, build y archivos sensibles (.env, .env.*, *.pem, *.key, id_rsa)", () => {
    const res = agent.executeTool("list_files", { path: ".", max_depth: 3 }, tmpWorkspace, "architect");
    assert.strictEqual(res.ok, true);
    const names = res.entries.map((e) => e.name);
    assert.deepStrictEqual(names, ["index.js"]);
  });

  it("en modo code, write_file siempre exige aprobación IPC y NO escribe en disco si approved === false", async () => {
    const targetFile = path.join(tmpWorkspace, "blocked.txt");
    let approvalRequested = false;
    let capturedToolResult = null;

    const res = await agent.runAgentLoop({
      messages: [{ role: "user", content: "crea blocked.txt" }],
      mode: "code",
      workspace: tmpWorkspace,
      autoApprove: true, // Incluso con true, modo code exige aprobación explícita para write_file
      onToolResult: (_name, r) => { capturedToolResult = r; },
      requestApproval: async (toolName, args, preview) => {
        approvalRequested = true;
        assert.strictEqual(toolName, "write_file");
        assert.strictEqual(args.path, "blocked.txt");
        assert.ok(preview && typeof preview.diff === "string" && preview.diff.includes("+hola"));
        return false;
      },
      callLLM: async () => ({
        ok: true,
        content: "",
        toolCalls: [{ id: "w1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "blocked.txt", content: "hola\n" }) } }],
        providerUsed: "cerebras",
        modelUsed: "qwen-3.8-27b",
        latencyMs: 40,
        failoverTrace: [],
      }),
    });

    assert.strictEqual(approvalRequested, true, "Debe disparar compuerta de aprobación");
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.errorCode, "USER_REJECTED");
    assert.strictEqual(capturedToolResult.rejected, true);
    assert.strictEqual(fs.existsSync(targetFile), false, "NO debe crear el archivo si approved === false");
  });

  it("en modo code, write_file escribe en disco solo cuando approved === true", async () => {
    const targetFile = path.join(tmpWorkspace, "approved.txt");
    let turn = 0;

    const res = await agent.runAgentLoop({
      messages: [{ role: "user", content: "crea approved.txt" }],
      mode: "code",
      workspace: tmpWorkspace,
      requestApproval: async () => true,
      callLLM: async () => {
        turn++;
        if (turn === 1) {
          return {
            ok: true,
            content: "",
            toolCalls: [{ id: "w2", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "approved.txt", content: "contenido aprobado\n" }) } }],
            providerUsed: "cerebras",
            modelUsed: "qwen-3.8-27b",
            latencyMs: 30,
            failoverTrace: [],
          };
        }
        return {
          ok: true,
          content: "",
          toolCalls: [{ id: "done", type: "function", function: { name: "attempt_completion", arguments: JSON.stringify({ summary: "Archivo creado." }) } }],
          providerUsed: "cerebras",
          modelUsed: "qwen-3.8-27b",
          latencyMs: 25,
          failoverTrace: [],
        };
      },
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(fs.existsSync(targetFile), true);
    assert.strictEqual(fs.readFileSync(targetFile, "utf8"), "contenido aprobado\n");
  });
});
