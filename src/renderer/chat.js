import { markdown } from "./markdown.js";
import { openSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const welcomeEl = $("welcome");
const messagesWrap = $("messages-wrap");
const composerInput = $("composer-input");
const sendBtn = $("cb-send");
const modelLabel = $("cb-model-label");
const modeSelect = $("cb-mode");
const modelSelect = $("cb-mode");
const modeLabelEl = $("cb-mode-label");
const attachBtn = $("cb-attach");
const micBtn = $("cb-mic");
const filePicker = $("file-picker");
const attachmentsEl = $("attachments");
const tbTitle = $("tb-title");
const autoFreeBtn = $("cb-autofree");
const autoFreeTier = $("cb-autofree-tier");
const consumptionFill = document.querySelector(".consumption-fill");
const consumptionText = $("cb-consumption-text");
const autoSelect = $("cb-auto");
const sbBranch = $("sb-branch");
const sbTokensIn = $("sb-tokens-in");
const sbTokensOut = $("sb-tokens-out");
const sbCost = $("sb-cost");
const sbRouter = $("sb-router-status");

let state = {
  ogApi: null,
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
  attachments: [],
  micRecording: false,
  mediaRecorder: null,
  micChunks: [],
  autoFree: null,
  autoFreeTierName: null,
  sessionTokens: 0,
  sessionTokensOut: 0,
  SESSION_TOKEN_LIMIT: 50000,
  routerStatus: "Sin llave gratuita",
};

/* ============ Init ============ */
export function initChat(ogApi) {
  state.ogApi = ogApi;

  // Enviar por botón
  sendBtn.addEventListener("click", () => sendMessage());

  // Enter envía (Shift+Enter = nueva línea)
  composerInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
    autoResize(composerInput);
  });
  composerInput.addEventListener("input", () => autoResize(composerInput));

  // Modo: selector [Code ▾] (Code, Architect, Ask, Debug)
  modeSelect.addEventListener("click", (e) => {
    if (e.target.id === "cb-mode-btn") renderModeDropdown();
  });
  modeSelect.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDropdown();
  });

  // Auto Free: activo por defecto al iniciar (T1), abre menú de niveles
  autoFreeBtn.addEventListener("click", async () => {
    renderAutoFreeDropdown();
  });
  ;(async () => {
    try {
      const sel = await state.ogApi.free.select({ tierPreference: 1 });
      if (sel.ok) {
        state.autoFree = { tier: sel.tier, modelId: sel.model.id };
        state.autoFreeTierName = sel.model.name;
      } else {
        state.autoFree = null;
        state.autoFreeTierName = null;
        showNoFreeProviderNotice();
      }
    } catch (_) {
      state.autoFree = null;
      state.autoFreeTierName = null;
      showNoFreeProviderNotice();
    }
    updateAutoFreeUI();
    updateStatusBar();
  })();

  // Selector de modelos
  modelSelect.addEventListener("click", (e) => {
    if (e.target.id === "cb-model-config") return openSettings();
    renderModelDropdown();
  });
  modelSelect.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDropdown();
  });
  window.addEventListener("click", (e) => {
    if (!modelSelect.contains(e.target)) closeDropdown();
  });

  // Barra de estado: actualizar router/rama/tokens periódicamente
  setInterval(updateStatusBar, 4000);

  // Adjuntar archivos
  attachBtn.addEventListener("click", () => filePicker.click());
  filePicker.addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) addAttachment(f);
    filePicker.value = "";
  });

  // Micrófono / dictado por voz
  micBtn.addEventListener("click", () => toggleMic());

  // ---------- Streaming estándar ----------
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

  // ---------- Agente multipaso ----------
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
    createErrorMessage(`Error del agente: ${esc(err)}`);
    finishAgentStream(true);
  });

  // ---------- Delegación de clics en tarjetas ----------
  messagesEl.addEventListener("click", (e) => {
    const approve = e.target.closest(".plan-approve");
    if (approve) {
      const id = approve.dataset.id;
      const card = messagesEl.querySelector(`.plan-card[data-id="${id}"]`);
      const planText = card ? card.querySelector(".plan-body").textContent : "";
      state.ogApi.chat.agentApprove(id, planText).then(() => card.remove());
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
      state.ogApi.chat.agentConfirm(id, true).then(() => removeToolConfirmCard(id));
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
    const rem = e.target.closest(".chip-remove");
    if (rem) {
      const idx = Number(rem.dataset.idx);
      state.attachments.splice(idx, 1);
      renderAttachments();
      return;
    }
  });

  updateAutoFreeUI();
}

/* ============ Adjuntos ============ */
function addAttachment(file) {
  const reader = new FileReader();
  reader.onload = (ev) => {
    state.attachments.push({
      name: file.name,
      type: file.type || "application/octet-stream",
      size: file.size,
      dataUrl: ev.target.result,
    });
    renderAttachments();
  };
  if (file.type.startsWith("image/")) {
    reader.readAsDataURL(file);
  } else {
    reader.readAsText(file).catch(() => {
      reader.readAsDataURL(file);
    });
  }
}

function renderAttachments() {
  attachmentsEl.innerHTML = "";
  state.attachments.forEach((a, i) => {
    const chip = document.createElement("div");
    chip.className = "attachment-chip";
    let thumb = "";
    if (a.type.startsWith("image/")) {
      thumb = `<img src="${a.dataUrl}" alt="">`;
    } else {
      thumb = `<span style="width:24px;height:24px;display:grid;place-items:center;border-radius:4px;background:var(--surface-hover);color:var(--text-muted);"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg></span>`;
    }
    chip.innerHTML = `${thumb}<span class="chip-name" title="${esc(a.name)}">${esc(a.name)}</span><button class="chip-remove" data-idx="${i}">×</button>`;
    attachmentsEl.appendChild(chip);
  });
}

/* ============ Micrófono ============ */
async function toggleMic() {
  if (state.micRecording) {
    stopMic();
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream);
    state.mediaRecorder = rec;
    state.micChunks = [];
    state.micRecording = true;
    micBtn.classList.add("rec");
    micBtn.title = "Detener grabación";

    rec.ondataavailable = (e) => { if (e.data.size) state.micChunks.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      state.mediaRecorder = null;
      state.micRecording = false;
      micBtn.classList.remove("rec");
      micBtn.title = "Dictado por voz";

      const blob = new Blob(state.micChunks, { type: "audio/webm" });
      const arrayBuffer = await blob.arrayBuffer();
      const base64 = arrayBufferToBase64(arrayBuffer);

      try {
        const res = await state.ogApi.audio.transcribe({ audioBase64: base64, mimeType: blob.type });
        if (res.ok && res.text) {
          composerInput.value = (composerInput.value ? composerInput.value + " " : "") + res.text;
          autoResize(composerInput);
        } else {
          showToast(res.error || "No se pudo transcribir el audio");
        }
      } catch (err) {
        showToast("Error de transcripción: " + esc(err.message));
      }
    };
    rec.onerror = () => {
      stopMic();
      showToast("Error al acceder al micrófono");
    };
    rec.start(200);
  } catch (err) {
    showToast("No se pudo iniciar el micrófono: " + esc(err.message));
  }
}

function stopMic() {
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    state.mediaRecorder.stop();
  }
  state.micRecording = false;
  micBtn.classList.remove("rec");
  micBtn.title = "Dictado por voz";
  if (state.mediaRecorder) {
    try { state.mediaRecorder.stream?.getTracks?.().forEach((t) => t.stop()); } catch (_) {}
    state.mediaRecorder = null;
  }
}

function arrayBufferToBase64(buf) {
  let binary = "";
  const bytes = new Uint8Array(buf);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) binary += String.fromCharCode(bytes[i]);
  return window.btoa(binary);
}

/* ============ Envío de mensaje ============ */
async function sendMessage() {
  const text = composerInput.value.trim();
  if ((!text && state.attachments.length === 0) || state.streaming) return;

  // Si no hay modelo activo ni Auto Free, error visible
  if (!state.activeModel && !state.autoFree) {
    createErrorMessage("Selecciona un modelo en el compositor antes de enviar.");
    return;
  }

  // Si no hay chat abierto, crear uno automáticamente
  if (!state.sessionId) {
    await appCreateNewChat();
    if (!state.sessionId) return;
  }

  // Construir contenido del mensaje (texto + adjuntos)
  const contentParts = [];
  if (text) contentParts.push({ type: "text", text });
  for (const a of state.attachments) {
    if (a.type.startsWith("image/")) {
      contentParts.push({ type: "image_url", image_url: { url: a.dataUrl } });
    } else {
      contentParts.push({ type: "text", text: `\n[Archivo adjunto: ${a.name}]\n${a.dataUrl}\n` });
    }
  }

  const userText = text || `[${state.attachments.length} archivo(s) adjunto(s)]`;

  composerInput.value = "";
  composerInput.style.height = "auto";
  state.attachments = [];
  renderAttachments();

  addMessage("user", userText);

  const messages = [{ role: "user", content: text }];
  let payloadModel = state.activeModel ? (state.activeModel.models?.[state.activeModel.activeModel] || state.activeModel.activeModel || "") : "";
  let payloadProfileId = state.activeModel ? state.activeModel.id : null;
  let useFree = false;
  let tierPreference = 1;
  if (state.autoFree) {
    useFree = true;
    tierPreference = state.autoFree.tier;
  }

  const payload = {
    id: state.sessionId || crypto.randomUUID(),
    model: payloadModel,
    modelProfileId: payloadProfileId,
    useFree,
    tierPreference,
    messages,
    mode: state.mode,
    workspace: state.workspace,
    attachments: state.attachments.slice(),
  };

  const tokens = Math.ceil((text || "").length / 4);
  state.sessionTokens += tokens;
  updateConsumption();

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

/* ============ Sesiones ============ */
async function appCreateNewChat() {
  const id = crypto.randomUUID();
  const now = Date.now();
  const session = {
    id,
    title: "Nuevo chat",
    updatedAt: now,
    messages: [],
    workspace: null,
  };
  try {
    const res = await state.ogApi.session.save(session);
    const newId = res.id || id;
    const sess = await state.ogApi.session.get(newId);
    if (sess) loadSession(sess);
    return true;
  } catch (e) {
    createErrorMessage("No se pudo crear el chat: " + esc(e.message));
    return false;
  }
}

export function loadSession(session) {
  state.sessionId = session.id;
  state.workspace = session.workspace || null;
  tbTitle.textContent = session.title || "Sesión";
  messagesEl.innerHTML = "";
  welcomeEl.style.display = "none";
  messagesWrap.classList.remove("hidden");
  (session.messages || []).forEach((m) => addMessage(m.role, m.content));
  scrollBottom();
  updateModelLabel();
}

export function newSession() {
  state.sessionId = null;
  state.workspace = null;
  state.abortId = null;
  state.streaming = false;
  state.agentPendingId = null;
  state.attachments = [];
  state.sessionTokens = 0;
  updateConsumption();
  renderAttachments();
  messagesEl.innerHTML = "";
  welcomeEl.style.display = "flex";
  messagesWrap.classList.add("hidden");
  tbTitle.textContent = "Sin sesión";
}

/* ============ Renderizado de mensajes ============ */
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
  content.textContent = (content.textContent || "") + text;
  content.innerHTML = markdown(content.textContent);
  state.sessionTokensOut += Math.ceil((text || "").length / 4);
  updateConsumption();
  updateStatusBar();
  scrollBottom();
}

function appendAgentText(id, text) {
  const el = ensureAgentAssistant(id);
  const content = el.querySelector(".msg-content");
  content.textContent = (content.textContent || "") + text;
  content.innerHTML = markdown(content.textContent);
  state.sessionTokensOut += Math.ceil((text || "").length / 4);
  updateConsumption();
  updateStatusBar();
  scrollBottom();
}

export function createErrorMessage(msg) {
  const div = document.createElement("div");
  div.className = "message assistant error-msg";
  div.innerHTML = `<div class="msg-content">${esc(msg)}</div>`;
  messagesEl.appendChild(div);
  scrollBottom();
  return div;
}

function addMessage(role, content) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.innerHTML = `<div class="msg-content">${markdown(content)}</div>`;
  messagesEl.appendChild(div);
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
    createErrorMessage(`Error: ${esc(err)}`);
  }
  updateStatusBar();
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
  let title = items[0]?.content?.slice(0, 40) || "Nuevo chat";
  // Auto-título: si el título actual es "Nuevo chat" y hay mensajes, usar los primeros 40 chars del primero
  const currentTitle = tbTitle ? tbTitle.textContent : "";
  if (currentTitle === "Nuevo chat" && items.length > 0) {
    title = items[0].content.slice(0, 40);
  }
  const session = {
    id: state.sessionId,
    title,
    updatedAt: Date.now(),
    messages: items,
    workspace: state.workspace,
  };
  state.ogApi.session.save(session).then(({ id }) => {
    state.sessionId = id;
    refreshSessionList();
    if (tbTitle && title !== "Nuevo chat") {
      tbTitle.textContent = title;
    }
  });
}

export async function exportSessionMd(sessionId) {
  try {
    const res = await state.ogApi.session.export({ id: sessionId });
    if (res.ok) {
      showToast(`Exportado a ${res.path}`);
      return res.path;
    } else {
      showToast(res.error || "Error al exportar");
      return null;
    }
  } catch (e) {
    showToast("Error al exportar: " + esc(e.message));
    return null;
  }
}

export function copySessionSummary(messages) {
  const lines = [];
  for (const m of messages) {
    lines.push(`${m.role}: ${m.content}`);
  }
  const text = lines.join("\n\n");
  return navigator.clipboard.writeText(text).then(() => {
    showToast("Copiado al portapapeles");
  }).catch((err) => {
    showToast("No se pudo copiar: " + esc(err.message));
  });
}

/* ============ Modelo ============ */
export function setConfig(cfg) {
  state.config = cfg;
  state.models = cfg.models || [];
  state.activeModelId = cfg.activeModelId || null;
  state.activeModel = state.models.find((m) => m.id === state.activeModelId) || null;
  updateModelLabel();
}

function updateModelLabel() {
  const name = state.activeModel ? state.activeModel.name : "Modelo";
  if (modelLabel) modelLabel.textContent = name;
  updateModePill();
}

function updateModePill() {
  if (modeLabelEl) modeLabelEl.textContent = state.mode;
  if (modeSelect) modeSelect.className = "mode-select";
}

function renderModeDropdown() {
  closeDropdown();
  const list = document.createElement("div");
  list.className = "model-list";
  const modes = ["Code", "Architect", "Ask", "Debug"];
  for (const m of modes) {
    const item = document.createElement("div");
    item.className = "model-item";
    item.style.cssText = "padding:8px 10px;border-bottom:1px solid var(--border);font-size:12px;cursor:pointer;";
    item.textContent = m;
    if (state.mode === m) item.style.fontWeight = "700";
    item.addEventListener("click", () => {
      state.mode = m;
      updateModePill();
      closeDropdown();
    });
    list.appendChild(item);
  }
  modeSelect.appendChild(list);
  window.addEventListener("click", function closeOnOutside(e) {
    if (!list.contains(e.target) && e.target !== modeSelect) {
      list.remove();
      window.removeEventListener("click", closeOnOutside);
    }
  }, { once: true });
}

async function updateStatusBar() {
  if (!sbBranch || !sbTokensIn || !sbTokensOut || !sbCost || !sbRouter) return;
  try {
    const res = await state.ogApi.changes.branch({ workspace: state.workspace });
    sbBranch.textContent = (res && res.ok) ? (res.branch || "—") : "—";
  } catch (_) { sbBranch.textContent = "—"; }
  try {
    const st = await state.ogApi.free.status({ tierPreference: 1 });
    const sel = st.selected;
    let text = "Sin llave gratuita";
    if (sel && !sel.error) {
      const tierText = sel.tier === 1 ? "Listo" : "Respaldo";
      text = `T${sel.tier} ${tierText}`;
    } else if (sel && sel.error === "NO_FREE_PROVIDER_CONFIGURED") {
      text = "Sin llave gratuita";
    }
    sbRouter.textContent = text;
    sbCost.textContent = "$0.00";
  } catch (_) { sbRouter.textContent = "Sin llave gratuita"; }
  sbTokensIn.textContent = state.sessionTokens.toLocaleString();
  sbTokensOut.textContent = state.sessionTokensOut.toLocaleString();
}

function showNoFreeProviderNotice() {
  const existing = messagesEl.querySelector(".no-free-notice");
  if (existing) return;
  const div = document.createElement("div");
  div.className = "message assistant error-msg no-free-notice";
  div.innerHTML = `<div class="msg-content"><div style="margin-bottom:8px">No hay proveedor gratuito ($0) configurado. Agrega una llave de OpenRouter, Groq o Gemini, o ejecuta Ollama localmente.</div><button class="btn btn-primary btn-sm" id="nb-configure-free">Configurar llave gratuita ($0)</button></div>`;
  messagesEl.appendChild(div);
  const btn = div.querySelector("#nb-configure-free");
  btn.addEventListener("click", () => {
    openSettings();
  });
  scrollBottom();
}

function updateAutoFreeUI() {
  if (!state.autoFree) {
    autoFreeBtn.classList.remove("active");
    autoFreeTier.textContent = "T1 · —";
    autoFreeTier.style.color = "var(--text-muted)";
  } else {
    autoFreeBtn.classList.add("active");
    autoFreeTier.textContent = `T${state.autoFree.tier} · ${state.autoFreeTierName || state.autoFree.modelId || ""}`;
    autoFreeTier.style.color = "var(--sb-accent)";
  }
}

function renderAutoFreeDropdown() {
  closeDropdown();
  const list = document.createElement("div");
  list.className = "model-list";
  list.style.cssText = "width:260px;";

  const header = document.createElement("div");
  header.style.cssText = "padding:8px 10px;border-bottom:1px solid var(--border);font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.6px;";
  header.textContent = "Modelos gratuitos";
  list.appendChild(header);

  const makeItem = (label, sub, onClick, active) => {
    const item = document.createElement("div");
    item.className = "model-item";
    item.style.cssText = "padding:8px 10px;border-bottom:1px solid var(--border);font-size:12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;";
    const left = document.createElement("span");
    left.textContent = label;
    left.style.whiteSpace = "nowrap";
    left.style.overflow = "hidden";
    left.style.textOverflow = "ellipsis";
    left.style.minWidth = "0";
    item.appendChild(left);
    if (sub) {
      const span = document.createElement("span");
      span.textContent = sub;
      span.style.fontSize = "10px";
      span.style.color = "var(--text-muted)";
      item.appendChild(span);
    }
    if (active) {
      const mark = document.createElement("span");
      mark.textContent = "✓";
      mark.style.color = "var(--sb-accent)";
      mark.style.fontWeight = "700";
      item.appendChild(mark);
    }
    item.addEventListener("click", onClick);
    list.appendChild(item);
  };

  // Apagado
  makeItem("Desactivado", null, () => {
    state.autoFree = null;
    state.autoFreeTierName = null;
    updateAutoFreeUI();
    closeDropdown();
  }, !state.autoFree);

  // Niveles T1, T2, T3
  for (const tier of [1, 2, 3]) {
    const tierLabels = { 1: "T1 — Razonamiento y código", 2: "T2 — Balanceados", 3: "T3 — Respaldo ligero" };
    makeItem(tierLabels[tier], "Selección automática por nivel", async () => {
      try {
        const sel = await state.ogApi.free.select({ tierPreference: tier });
        if (sel.ok) {
          state.autoFree = { tier, modelId: sel.model.id };
          state.autoFreeTierName = sel.model.name;
          updateAutoFreeUI();
        } else {
          showToast("No hay proveedor gratuito disponible en este nivel");
        }
      } catch (_) {
        showToast("Error al seleccionar modelo gratuito");
      }
      closeDropdown();
    }, state.autoFree && state.autoFree.tier === tier);
  }

  // Separador
  const sep = document.createElement("div");
  sep.style.cssText = "height:1px;background:var(--border);margin:6px 0;";
  list.appendChild(sep);

  // Modelos manuales
  makeItem("Modelos manuales", "Seleccionar un modelo específico", () => {
    renderModelDropdown();
    closeDropdown();
  });

  // Configurar API keys
  makeItem("Configurar API keys…", "OpenRouter, Groq, Gemini, Ollama", () => {
    openSettings();
    closeDropdown();
  });

  modelSelect.appendChild(list);

  window.addEventListener("click", function closeOnOutside(e) {
    if (!list.contains(e.target) && e.target !== autoFreeBtn) {
      list.remove();
      window.removeEventListener("click", closeOnOutside);
    }
  }, { once: true });
}

function updateConsumption() {
  if (!consumptionFill || !consumptionText) return;
  const pct = Math.min(state.sessionTokens / state.SESSION_TOKEN_LIMIT, 1);
  const offset = 75 * (1 - pct);
  consumptionFill.style.strokeDashoffset = offset;
  consumptionText.textContent = `${state.sessionTokens.toLocaleString()}/${state.SESSION_TOKEN_LIMIT.toLocaleString()}`;
}

function renderModelDropdown() {
  closeDropdown();
  const list = document.createElement("div");
  list.className = "model-list";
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

/* ============ Utilidades ============ */
function scrollBottom() {
  const wrap = messagesWrap;
  wrap.scrollTop = wrap.scrollHeight;
}

function autoResize(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 160) + "px";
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

/* ---------- Tarjetas de agente ---------- */
export function createPlanCard(id, planText) {
  const card = document.createElement("div");
  card.className = "message assistant plan-card";
  card.dataset.id = id;
  card.innerHTML = `
    <div class="msg-content">
      <div class="plan-header">Plan generado (modo Plan)</div>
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
      <div class="tool-header">Herramienta</div>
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
      <div class="tool-header">Confirmar herramienta (Manual)</div>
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
