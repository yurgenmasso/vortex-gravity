import { markdown } from "./markdown.js";

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const welcomeEl = $("welcome");
const conversationEl = $("conversation");
const composerInput = $("composer-input");
const sendBtn = $("cb-send");
const autoBtn = $("cb-auto");
const modelLabel = $("cb-model-label");
const modelSelect = $("cb-model");
const modePill = $("cb-mode");

let state = {
  sessionId: null,
  models: [],
  activeModelId: null,
  activeModel: null,
  streaming: false,
  abortId: null,
  autoConfirm: true,
  mode: "Ask",
  workspace: null,
  agentPendingId: null,
};

export function initChat(ogApi) {
  state.ogApi = ogApi;

  sendBtn.addEventListener("click", () => sendMessage());
  composerInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
    autoResize(composerInput);
  });
  composerInput.addEventListener("input", () => autoResize(composerInput));

  autoBtn.addEventListener("click", () => {
    state.autoConfirm = !state.autoConfirm;
    autoBtn.textContent = state.autoConfirm ? "Auto" : "Manual";
    autoBtn.classList.toggle("active", !state.autoConfirm);
  });

  modePill.addEventListener("click", () => {
    const order = ["Ask", "Plan", "Code"];
    const idx = order.indexOf(state.mode);
    state.mode = order[(idx + 1) % order.length];
    updateModePill();
  });

  modelSelect.addEventListener("click", (e) => {
    if (e.target.id === "cb-model-config") return openModelManager();
    renderModelDropdown();
  });
  modelSelect.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDropdown();
  });

  window.addEventListener("click", (e) => {
    if (!modelSelect.contains(e.target)) closeDropdown();
  });

  // ---------- Standard streaming ----------
  ogApi.chat.onChunk((id, chunk) => {
    if (id !== state.abortId) return;
    if (chunk.role === "assistant") ensureAssistantMessage();
    appendAssistantText(chunk.content);
    scrollBottom();
  });
  ogApi.chat.onEnd((id, aborted) => {
    if (id !== state.abortId) return;
    finishStreaming(aborted);
  });
  ogApi.chat.onError((id, err) => {
    if (id !== state.abortId) return;
    finishStreaming(false, err);
  });

  // ---------- Agent multi-paso ----------
  ogApi.chat.onAgentChunk((id, text) => {
    if (id !== state.abortId) return;
    ensureAgentAssistant(id);
    appendAgentText(id, text);
    scrollBottom();
  });
  ogApi.chat.onAgentToolCall((id, name, args) => {
    createToolCallCard(id, name, args);
    if (!state.autoConfirm) {
      state.agentPendingId = id;
      createToolConfirmCard(id, name, args);
    }
  });
  ogApi.chat.onAgentToolResult((id, name, result) => {
    updateToolResult(id, name, result);
    removeToolConfirmCard(id);
    state.agentPendingId = null;
  });
  ogApi.chat.onAgentPlan((id, plan) => {
    createPlanCard(id, plan);
  });
  ogApi.chat.onAgentToolConfirm((id, name, args) => {
    state.agentPendingId = id;
    createToolConfirmCard(id, name, args);
  });
  ogApi.chat.onAgentEnd((id, aborted) => {
    if (id !== state.abortId) return;
    finishAgentStream(aborted);
  });
  ogApi.chat.onAgentError((id, err) => {
    if (id !== state.abortId) return;
    const errDiv = document.createElement("div");
    errDiv.className = "message assistant";
    errDiv.innerHTML = `<div class="msg-content" style="color:#e84141">Error del agente: ${esc(err)}</div>`;
    messagesEl.appendChild(errDiv);
    scrollBottom();
    finishAgentStream(true);
  });

  // ---------- Delegación de clics en tarjetas ----------
  messagesEl.addEventListener("click", (e) => {
    const approve = e.target.closest(".plan-approve");
    if (approve) {
      const id = approve.dataset.id;
      const card = messagesEl.querySelector(`.plan-card[data-id="${id}"]`);
      const planText = card ? card.querySelector(".plan-body").textContent : "";
      state.ogApi.chat.agentApprove(id, planText).then(() => {
        card.remove();
      });
      return;
    }
    const reject = e.target.closest(".plan-reject");
    if (reject) {
      const id = reject.dataset.id;
      messagesEl.querySelector(`.plan-card[data-id="${id}"]`)?.remove();
      finishAgentStream(true);
      return;
    }
    const yes = e.target.closest(".tool-confirm-yes");
    if (yes) {
      const id = yes.dataset.id;
      state.ogApi.chat.agentConfirm(id, true).then(() => {
        removeToolConfirmCard(id);
      });
      return;
    }
    const no = e.target.closest(".tool-confirm-no");
    if (no) {
      const id = no.dataset.id;
      state.ogApi.chat.agentConfirm(id, false).then(() => {
        removeToolConfirmCard(id);
        finishAgentStream(true);
      });
      return;
    }
  });
}

function updateModePill() {
  modePill.textContent = state.mode;
  modePill.className = "pill mode-pill";
  modePill.classList.add(`mode-${state.mode.toLowerCase()}`);
}

export function setConfig(cfg) {
  state.config = cfg;
  state.models = cfg.models || [];
  state.activeModelId = cfg.activeModelId || null;
  state.activeModel = state.models.find((m) => m.id === state.activeModelId) || null;
  updateModelLabel();
}

export function loadSession(session) {
  state.sessionId = session.id;
  state.workspace = session.workspace || null;
  $("tb-session").textContent = session.title || "Sesión";
  messagesEl.innerHTML = "";
  (session.messages || []).forEach((m) => addMessage(m.role, m.content));
  welcomeEl.style.display = "none";
  conversationEl.style.display = "flex";
  scrollBottom();
  updateModelLabel();
}

export function newSession() {
  state.sessionId = null;
  state.workspace = null;
  state.abortId = null;
  state.streaming = false;
  state.agentPendingId = null;
  messagesEl.innerHTML = "";
  welcomeEl.style.display = "flex";
  conversationEl.style.display = "none";
  $("tb-session").textContent = "Sin sesión";
}

function sendMessage() {
  const text = composerInput.value.trim();
  if (!text || state.streaming) return;
  if (!state.activeModel) {
    showToast("Selecciona un modelo en el compositor");
    return;
  }

  composerInput.value = "";
  composerInput.style.height = "auto";
  addMessage("user", text);

  const messages = [{ role: "user", content: text }];
  const modelId = state.activeModel.models?.[state.activeModel.activeModel] || state.activeModel.activeModel || "";
  const payload = {
    id: state.sessionId || crypto.randomUUID(),
    model: modelId,
    baseUrl: state.activeModel.baseUrl || "",
    apiKey: state.activeModel.apiKey || "",
    messages,
    mode: state.mode,
    workspace: state.workspace,
  };

  state.streaming = true;
  state.abortId = payload.id;
  state.agentPendingId = null;
  sendBtn.classList.add("stop");
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="23" y1="4" x2="1" y2="20"></line><line x1="1" y1="4" x2="23" y2="20"></line></svg>';
  sendBtn.title = "Detener";

  const promise = state.mode === "Ask"
    ? state.ogApi.chat.stream(payload)
    : state.ogApi.chat.agent(payload);

  promise.catch((err) => {
    finishStreaming(false, err.message || String(err));
  });
}

function ensureAssistantMessage() {
  let el = messagesEl.querySelector(".streaming");
  if (!el) {
    el = document.createElement("div");
    el.className = "message assistant streaming";
    el.innerHTML = '<div class="msg-content"></div><div class="typing"><span></span><span></span><span></span></div>';
    messagesEl.appendChild(el);
    scrollBottom();
  }
  return el;
}

function ensureAgentAssistant(id) {
  let el = messagesEl.querySelector(`.agent-stream[data-id="${id}"]`);
  if (!el) {
    el = document.createElement("div");
    el.className = "message assistant agent-stream";
    el.dataset.id = id;
    el.innerHTML = '<div class="msg-content"></div>';
    messagesEl.appendChild(el);
    scrollBottom();
  }
  return el;
}

function appendAssistantText(text) {
  const el = ensureAssistantMessage();
  const content = el.querySelector(".msg-content");
  const typing = el.querySelector(".typing");
  if (typing) typing.remove();
  content.innerHTML = markdown(content.textContent + text);
  scrollBottom();
}

function appendAgentText(id, text) {
  const el = ensureAgentAssistant(id);
  const content = el.querySelector(".msg-content");
  content.innerHTML = markdown(content.textContent + text);
  scrollBottom();
}

function finishStreaming(aborted, err) {
  state.streaming = false;
  sendBtn.classList.remove("stop");
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
  sendBtn.title = "Enviar";

  const streaming = messagesEl.querySelector(".streaming");
  if (streaming) streaming.classList.remove("streaming");

  state.abortId = null;
  if (err) {
    const errDiv = document.createElement("div");
    errDiv.className = "message assistant";
    errDiv.innerHTML = `<div class="msg-content" style="color:#e84141">Error: ${esc(err)}</div>`;
    messagesEl.appendChild(errDiv);
    scrollBottom();
  }

  persistSession();
}

function finishAgentStream(aborted) {
  state.streaming = false;
  state.abortId = null;
  state.agentPendingId = null;
  sendBtn.classList.remove("stop");
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
  sendBtn.title = "Enviar";
  const streams = messagesEl.querySelectorAll(".agent-stream");
  streams.forEach((s) => s.classList.remove("agent-stream"));
  persistSession();
}

function persistSession() {
  if (!state.sessionId) return;
  const items = [];
  messagesEl.querySelectorAll(".message").forEach((m) => {
    const role = m.classList.contains("user") ? "user" : "assistant";
    const contentEl = m.querySelector(".msg-content");
    const content = contentEl ? contentEl.textContent : "";
    items.push({ role, content });
  });
  const session = {
    id: state.sessionId,
    title: items[0]?.content?.slice(0, 40) || "Nueva sesión",
    updatedAt: Date.now(),
    messages: items,
    workspace: state.workspace,
  };
  state.ogApi.session.save(session).then(({ id }) => {
    state.sessionId = id;
    refreshSessionList();
  });
}

function addMessage(role, content) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.innerHTML = `<div class="msg-content">${markdown(content)}</div>`;
  messagesEl.appendChild(div);
  scrollBottom();
}

function autoResize(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 160) + "px";
}

function updateModelLabel() {
  const name = state.activeModel ? state.activeModel.name : "Modelo";
  modelLabel.textContent = name;
  updateModePill();
}

function renderModelDropdown() {
  closeDropdown();
  const list = document.createElement("div");
  list.className = "model-list";
  list.style.cssText = "position:absolute;bottom:calc(100% + 6px);left:0;right:0;border:1px solid var(--border);border-radius:10px;background:var(--surface);box-shadow:var(--shadow-lg);z-index:60;max-height:260px;overflow:auto;";
  for (const m of state.models) {
    const item = document.createElement("div");
    item.className = "model-item";
    item.style.cssText = "padding:8px 10px;border-bottom:1px solid var(--border);font-size:12px;cursor:pointer;";
    item.textContent = m.name;
    if (state.activeModelId === m.id) item.style.fontWeight = "700";
    item.addEventListener("click", () => {
      state.activeModelId = m.id;
      state.activeModel = m;
      const next = { ...state.config, activeModelId: m.id };
      state.ogApi.config.set(next);
      state.config = next;
      updateModelLabel();
      closeDropdown();
    });
    list.appendChild(item);
  }
  modelSelect.appendChild(list);
}

function closeDropdown() {
  const list = modelSelect.querySelector(".model-list");
  if (list) list.remove();
}

async function openModelManager() {
  const { openModelManager: omm } = await import("./models.js");
  omm(state.ogApi, {
    onChange: (cfg) => {
      state.models = cfg.models;
      state.activeModelId = cfg.activeModelId;
      state.activeModel = state.models.find((m) => m.id === cfg.activeModelId) || null;
      updateModelLabel();
    },
  });
}

function scrollBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function showToast(msg) {
  const t = document.createElement("div");
  t.textContent = msg;
  t.style.cssText = "position:fixed;bottom:170px;left:50%;transform:translateX(-50%);background:#18181b;color:#fff;padding:8px 14px;border-radius:8px;font-size:12px;z-index:200;opacity:0;transition:opacity .2s;";
  document.body.appendChild(t);
  requestAnimationFrame(() => (t.style.opacity = 1));
  setTimeout(() => {
    t.style.opacity = 0;
    setTimeout(() => t.remove(), 200);
  }, 2000);
}

export function refreshSessionList() {
  if (typeof window._refreshSessions === "function") window._refreshSessions();
}

// ---------- Agent UI helpers (used by app.js delegation and internally) ----------

export function createPlanCard(id, planText) {
  const card = document.createElement("div");
  card.className = "message assistant plan-card";
  card.dataset.id = id;
  card.innerHTML = `
    <div class="msg-content">
      <div class="plan-header">📋 Plan generado (modo Plan)</div>
      <div class="plan-body">${markdown(planText)}</div>
      <div class="plan-actions">
        <button class="btn btn-primary plan-approve" data-id="${id}">Aprobar y ejecutar</button>
        <button class="btn btn-ghost plan-reject" data-id="${id}">Descartar</button>
      </div>
    </div>`;
  messagesEl.appendChild(card);
  scrollBottom();
  return card;
}

export function createToolCallCard(id, toolName, args) {
  const card = document.createElement("div");
  card.className = "message assistant tool-card streaming";
  card.dataset.id = id;
  card.dataset.tool = escAttr(toolName);
  card.innerHTML = `
    <div class="msg-content">
      <div class="tool-header">🔧 ${esc(toolName)}</div>
      <div class="tool-args">${esc(JSON.stringify(args, null, 2))}</div>
      <div class="tool-status">Ejecutando...</div>
    </div>`;
  messagesEl.appendChild(card);
  scrollBottom();
  return card;
}

export function updateToolResult(id, toolName, result) {
  const sel = `.tool-card[data-id="${id}"][data-tool="${escAttr(toolName)}"]`;
  let card = messagesEl.querySelector(sel);
  if (!card) {
    card = createToolCallCard(id, toolName, {});
  }
  const status = card.querySelector(".tool-status");
  const ok = result.ok !== false;
  status.textContent = ok ? "✓ Completado" : "✗ Error";
  status.style.color = ok ? "var(--sb-accent)" : "#e84141";
  const argsDiv = card.querySelector(".tool-args");
  argsDiv.innerHTML += `<div class="tool-result">${ok ? "Resultado:" : "Error:"} <pre>${esc(JSON.stringify(result, null, 2))}</pre></div>`;
  card.classList.remove("streaming");
  scrollBottom();
}

export function createToolConfirmCard(id, toolName, args) {
  removeToolConfirmCard(id);
  const card = document.createElement("div");
  card.className = "message assistant tool-confirm-card";
  card.dataset.id = id;
  card.innerHTML = `
    <div class="msg-content">
      <div class="tool-header">⏸ Confirmar herramienta (Manual)</div>
      <div class="tool-args"><strong>${esc(toolName)}</strong><br>${esc(JSON.stringify(args, null, 2))}</div>
      <div class="tool-actions">
        <button class="btn btn-primary tool-confirm-yes" data-id="${id}">Ejecutar</button>
        <button class="btn btn-ghost tool-confirm-no" data-id="${id}">Rechazar</button>
      </div>
    </div>`;
  messagesEl.appendChild(card);
  scrollBottom();
  return card;
}

export function removeToolConfirmCard(id) {
  const card = messagesEl.querySelector(`.tool-confirm-card[data-id="${id}"]`);
  if (card) card.remove();
}

export function agentConfirm(id, approved) {
  return state.ogApi.chat.agentConfirm(id, approved);
}
export function agentApprove(id, plan) {
  return state.ogApi.chat.agentApprove(id, plan);
}

export function endAgentStreaming() {
  state.streaming = false;
  state.abortId = null;
  state.agentPendingId = null;
  sendBtn.classList.remove("stop");
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
  sendBtn.title = "Enviar";
}

function escAttr(s) {
  return String(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
