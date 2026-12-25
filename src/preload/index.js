const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ogApi", {
  config: {
    get: () => ipcRenderer.invoke("config:get"),
    set: (cfg) => ipcRenderer.invoke("config:set", cfg),
  },
  models: {
    list: (opts) => ipcRenderer.invoke("models:list", opts),
    catalog: () => ipcRenderer.invoke("models:catalog"),
    test: (opts) => ipcRenderer.invoke("models:test", opts),
  },
  chat: {
    stream: (payload) => ipcRenderer.invoke("chat:stream", payload),
    agent: (payload) => ipcRenderer.invoke("chat:agent", payload),
    agentConfirm: (id, approved) => ipcRenderer.invoke("chat:agent:confirm", { id, approved }),
    agentApprove: (id, plan) => ipcRenderer.invoke("chat:agent:approve", { id, plan }),
    abort: (id) => ipcRenderer.invoke("chat:abort", typeof id === "object" && id !== null ? id : { id }),
    onChunk: (cb) => ipcRenderer.on("chat:chunk", (_, id, chunk) => cb(id, chunk)),
    onMeta: (cb) => ipcRenderer.on("chat:meta", (_, id, meta) => cb(id, meta)),
    onEnd: (cb) => ipcRenderer.on("chat:end", (_, id, aborted) => cb(id, aborted)),
    onError: (cb) => ipcRenderer.on("chat:error", (_, id, err) => cb(id, err)),
    onAgentChunk: (cb) => ipcRenderer.on("agent:chunk", (_, id, text) => cb(id, text)),
    onAgentToolCall: (cb) => ipcRenderer.on("agent:tool_call", (_, id, name, args, preview) => cb(id, name, args, preview)),
    onAgentToolResult: (cb) => ipcRenderer.on("agent:tool_result", (_, id, name, result) => cb(id, name, result)),
    onAgentPlan: (cb) => ipcRenderer.on("agent:plan", (_, id, plan) => cb(id, plan)),
    onAgentToolConfirm: (cb) => ipcRenderer.on("agent:tool_confirm", (_, id, name, args, preview) => cb(id, name, args, preview)),
    onAgentEnd: (cb) => ipcRenderer.on("agent:end", (_, id, aborted) => cb(id, aborted)),
    onAgentError: (cb) => ipcRenderer.on("agent:error", (_, id, err) => cb(id, err)),
    onActivity: (cb) => ipcRenderer.on("chat:activity", (_, payload) => cb(payload)),
    off: (channel) => ipcRenderer.removeAllListeners(channel),
  },
  session: {
    list: () => ipcRenderer.invoke("session:list"),
    get: (id) => ipcRenderer.invoke("session:get", id),
    save: (s) => ipcRenderer.invoke("session:save", s),
    delete: (id) => ipcRenderer.invoke("session:delete", id),
    rename: (opts) => ipcRenderer.invoke("session:rename", opts),
    export: (opts) => ipcRenderer.invoke("session:export", opts),
  },
  chats: {
    create: (payload) => ipcRenderer.invoke("chats:create", payload),
  },
  workspace: {
    open: () => ipcRenderer.invoke("workspace:open"),
    list: () => ipcRenderer.invoke("workspace:list"),
    add: () => ipcRenderer.invoke("workspace:add"),
    remove: (id) => ipcRenderer.invoke("workspace:remove", { id }),
    setActive: (wsPath) => ipcRenderer.invoke("workspace:setActive", { path: wsPath }),
  },
  files: {
    tree: (workspace) => ipcRenderer.invoke("files:tree", { workspace }),
    read: (opts) => ipcRenderer.invoke("files:read", opts),
    write: (opts) => ipcRenderer.invoke("files:write", opts),
  },
  notebook: {
    list: (workspace) => ipcRenderer.invoke("notebook:list", { workspace }),
    read: (opts) => ipcRenderer.invoke("notebook:read", opts),
    write: (opts) => ipcRenderer.invoke("notebook:write", opts),
  },
  changes: {
    list: (workspace) => ipcRenderer.invoke("changes:list", { workspace }),
    diff: (opts) => ipcRenderer.invoke("changes:diff", opts),
    branch: (opts) => ipcRenderer.invoke("changes:branch", opts),
  },
  providers: {
    save: (opts) => ipcRenderer.invoke("providers:save", opts),
    test: (opts) => ipcRenderer.invoke("providers:test", opts),
    removeKey: (opts) => ipcRenderer.invoke("providers:removeKey", opts),
  },
  env: {
    detect: () => ipcRenderer.invoke("env:detect"),
  },
  ollama: {
    listModels: () => ipcRenderer.invoke("ollama:listModels"),
  },
  settings: {
    get: () => ipcRenderer.invoke("config:get"),
    update: (cfg) => ipcRenderer.invoke("config:set", cfg),
  },
  terminal: {
    spawn: (opts) => ipcRenderer.invoke("terminal:spawn", opts),
    send: (opts) => ipcRenderer.invoke("terminal:send", opts),
    kill: (opts) => ipcRenderer.invoke("terminal:kill", opts),
    read: (opts) => ipcRenderer.invoke("terminal:read", opts),
  },
  audio: {
    transcribe: (opts) => ipcRenderer.invoke("audio:transcribe", opts),
  },
  free: {
    status: (opts) => ipcRenderer.invoke("free:status", opts),
    refresh: () => ipcRenderer.invoke("free:refresh"),
    select: (opts) => ipcRenderer.invoke("free:select", opts),
    health: () => ipcRenderer.invoke("free:health"),
    ping: (opts) => ipcRenderer.invoke("free:ping", opts),
    testCascade: () => ipcRenderer.invoke("free:testCascade"),
  },
  billing: {
    openProvider: (providerId) => ipcRenderer.invoke("billing:openProvider", providerId),
  },
  local: {
    discover: (opts) => ipcRenderer.invoke("local:discover", opts),
    models: () => ipcRenderer.invoke("local:models"),
  },
  vortex: {
    connect: (opts) => ipcRenderer.invoke("vortex:connect", opts),
    disconnect: () => ipcRenderer.invoke("vortex:disconnect"),
    status: () => ipcRenderer.invoke("vortex:status"),
    models: () => ipcRenderer.invoke("vortex:models"),
  },
  app: {
    version: () => ipcRenderer.invoke("app:version"),
  },
  runtime: {
    onError: (cb) => ipcRenderer.on("runtime:error", (_, payload) => cb(payload)),
  },
  window: {
    minimize: () => ipcRenderer.invoke("window:minimize"),
    maximize: () => ipcRenderer.invoke("window:maximize"),
    close: () => ipcRenderer.invoke("window:close"),
  },
  shell: {
    openExternal: (url) => ipcRenderer.invoke("shell:openExternal", url),
  },
  clipboard: {
    writeText: (text) => ipcRenderer.invoke("clipboard:writeText", text),
  },
  update: {
    startBackgroundDownload: (opts) => ipcRenderer.invoke("update:startBackgroundDownload", opts),
    installForegroundUpdate: (opts) => ipcRenderer.invoke("update:installForegroundUpdate", opts),
    onUpdateProgress: (cb) => ipcRenderer.on("update:progress", (_, p) => cb(p)),
    onUpdateReady: (cb) => ipcRenderer.on("update:ready", (_, p) => cb(p)),
  },
  asset: {
    getUrl: (name) => ipcRenderer.invoke("asset:getUrl", name),
    getMonacoBaseUrl: () => ipcRenderer.invoke("asset:getMonacoBaseUrl"),
  },
});

// Captura global de errores del preload (sin imprimir secretos ni contenido)
window.addEventListener("error", (e) => {
  try { console.error("[PRELOAD ERROR]", e.message || String(e), e.filename || "", e.lineno || ""); } catch (_) {}
});
window.addEventListener("unhandledrejection", (e) => {
  try { console.error("[PRELOAD UNHANDLED]", String(e.reason || e)); } catch (_) {}
});
