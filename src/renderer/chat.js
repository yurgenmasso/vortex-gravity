import { markdown } from "./markdown.js";
import { openSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const welcomeEl = $("welcome");
const wlProjectEl = $("wl-project");
const messagesWrap = $("messages-wrap");
const composerInput = $("composer-input");
const sendBtn = $("cb-send");
const modeSelect = $("cb-mode");
const modeLabelEl = $("cb-mode-label");
const attachBtn = $("cb-attach");
const filePicker = $("file-picker");
const attachmentsEl = $("attachments");
const tbTitle = $("tb-title");
const autoFreeBtn = $("cb-autofree");
const sbContextRing = $("sb-context-ring");
const sbCost = $("sb-cost");
const sbTokensIn = $("sb-tokens-in");
const sbTokensOut = $("sb-tokens-out");
const cbAutoBtn = $("cb-auto");
const cbAutoLabel = $("cb-auto-label");
const activityBar = $("activity-bar");
const activityIcon = $("activity-icon");
const activityLabel = $("activity-label");
const activityDetail = $("activity-detail");
const activityTime = $("activity-time");

const SVG_NS = "http://www.w3.org/2000/svg";
let activityStart = 0;
let activityRaf = 0;
let activityPhase = "idle";

function makeSvg(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const k in attrs) el.setAttribute(k, attrs[k]);
  }
  return el;
}

function setActivityIcon(phase) {
  activityIcon.textContent = "";
  activityIcon.classList.remove("spin", "pulse");
  if (phase === "thinking") {
    activityIcon.classList.add("pulse");
    activityIcon.appendChild(makeSvg("circle", { cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "2" }));
  } else if (phase === "streaming") {
    activityIcon.classList.add("spin");
    activityIcon.appendChild(makeSvg("path", { d: "M8 2a6 6 0 1 1-6 6", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }));
  } else if (phase === "running") {
    activityIcon.classList.add("spin");
    activityIcon.appendChild(makeSvg("circle", { cx: "8", cy: "8", r: "5", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-dasharray": "3 3" }));
  } else if (phase === "waiting") {
    activityIcon.classList.add("pulse");
    activityIcon.appendChild(makeSvg("circle", { cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "2" }));
    activityIcon.appendChild(makeSvg("line", { x1: "8", y1: "5", x2: "8", y2: "8", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }));
  } else if (phase === "error") {
    activityIcon.appendChild(makeSvg("line", { x1: "4", y1: "4", x2: "12", y2: "12", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }));
    activityIcon.appendChild(makeSvg("line", { x1: "12", y1: "4", x2: "4", y2: "12", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round" }));
  } else if (phase === "cancelled") {
    activityIcon.appendChild(makeSvg("circle", { cx: "8", cy: "8", r: "6", fill: "none", stroke: "currentColor", "stroke-width": "2" }));
  } else {
    activityIcon.appendChild(makeSvg("path", { d: "M3 8l3 3 7-7", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" }));
  }
}

function tickActivity() {
  if (!activityStart || activityPhase === "idle" || activityPhase === "error" || activityPhase === "cancelled") {
    activityRaf = 0;
    return;
  }
  const secs = (Date.now() - activityStart) / 1000;
  activityTime.textContent = secs.toFixed(1) + "s";
  activityRaf = requestAnimationFrame(tickActivity);
}

export function setActivity(payload) {
  if (!payload || !activityBar) return;
  const phase = String(payload.phase || "idle");
  if (payload.sessionId && state.abortId && payload.sessionId !== state.abortId) return;
  activityPhase = phase;
  if (phase === "thinking") {
    activityStart = Date.now();
  }
  if (phase === "idle") {
    activityLabel.textContent = payload.label || "Completed";
    activityDetail.textContent = payload.detail || "";
    activityTime.textContent = activityStart ? ((Date.now() - activityStart) / 1000).toFixed(1) + "s" : "";
    setActivityIcon("idle");
    activityBar.classList.remove("hidden");
    if (activityRaf) cancelAnimationFrame(activityRaf);
    activityRaf = 0;
    window.setTimeout(() => {
      if (activityPhase === "idle") activityBar.classList.add("hidden");
    }, 2500);
    return;
  }
  if (phase === "error" || phase === "cancelled") {
    activityLabel.textContent = payload.label || (phase === "error" ? "Error" : "Cancelled");
    activityDetail.textContent = payload.detail || "";
    setActivityIcon(phase);
    activityBar.classList.remove("hidden");
    if (activityRaf) cancelAnimationFrame(activityRaf);
    activityRaf = 0;
    window.setTimeout(() => {
      if (activityPhase === phase) activityBar.classList.add("hidden");
    }, 4000);
    return;
  }
  activityLabel.textContent = payload.label || phase;
  activityDetail.textContent = payload.detail || "";
  setActivityIcon(phase);
  activityBar.classList.remove("hidden");
  if (!activityRaf) activityRaf = requestAnimationFrame(tickActivity);
}

export function resetActivity() {
  activityPhase = "idle";
  activityStart = 0;
  activityTime.textContent = "";
  activityLabel.textContent = "";
  activityDetail.textContent = "";
  if (activityRaf) cancelAnimationFrame(activityRaf);
  activityRaf = 0;
  if (activityBar) activityBar.classList.add("hidden");
}

let state = {
  ogApi: null,
  sessionId: null,
  models: [],
  activeModelId: null,
  activeModel: null,
  streaming: false,
  abortId: null,
  autoConfirm: false,
  mode: "Code",
  workspace: null,
  agentPendingId: null,
  attachments: [],
  autoFree: null,
  autoFreeTier: "T1",
  autoFreeModelName: null,
  autoFreeProvider: null,
  sessionTokens: 0,
  sessionTokensOut: 0,
  SESSION_TOKEN_LIMIT: 50000,
  routerStatus: "Sin llave gratuita",
  contextPct: 0,
  modelsCatalog: [],
  favModels: new Set(),
  approvalMode: "manual",
  sessionTitle: null,
};

/* ============ Init ============ */
export function initChat(ogApi) {
  state.ogApi = ogApi;

  // Enviar o detener por botón
  sendBtn.addEventListener("click", () => {
    if (state.streaming && state.abortId) {
      stopGeneration();
      return;
    }
    Promise.resolve(sendMessage()).catch(() => {});
  });

  // Enter envía (Shift+Enter = nueva línea)
  composerInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      Promise.resolve(sendMessage()).catch(() => {});
    }
    autoResize(composerInput);
  });
  composerInput.addEventListener("input", () => autoResize(composerInput));

  // Modo: popover hacia arriba (Architect, Code, Debug)
  modeSelect.addEventListener("click", () => {
    renderModePopover();
  });
  modeSelect.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopover();
  });

  // Auto Free: popover de modelos hacia arriba (2 columnas)
  autoFreeBtn.addEventListener("click", async () => {
    await renderModelPopover();
  });
  autoFreeBtn.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopover();
  });

  // Permisos: popover hacia arriba (Auto / Manual)
  cbAutoBtn.addEventListener("click", () => renderPermissionsPopover());
  cbAutoBtn.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopover();
  });

  ;(async () => {
    let st = null;
    try {
      st = await state.ogApi.free.status({ tierPreference: 1 });
    } catch (_) {}
    try {
      const sel = await state.ogApi.free.select({ tierPreference: 1 });
      if (sel && sel.ok && sel.model) {
        state.autoFree = { tier: sel.tier || 1, modelId: sel.model.modelId || sel.model.id, provider: sel.model.provider };
        state.autoFreeTier = `T${sel.tier || 1}`;
        state.autoFreeModelName = sel.model.name;
        state.autoFreeProvider = sel.model.provider;
      } else {
        state.autoFree = { tier: 1, modelId: "auto-free", provider: "auto" };
        state.autoFreeTier = "T1";
        state.autoFreeModelName = null;
        state.autoFreeProvider = null;
      }
    } catch (_) {
      state.autoFree = { tier: 1, modelId: "auto-free", provider: "auto" };
      state.autoFreeTier = "T1";
      state.autoFreeModelName = null;
      state.autoFreeProvider = null;
    }
    const hasFreeProvider = !!(st && st.hasFreeProvider);
    if (!hasFreeProvider) {
      showNoFreeProviderNotice();
    } else {
      const prev = document.querySelector(".no-free-notice");
      if (prev) prev.remove();
    }
    updateAutoFreeUI();
    updateStatusBar();
  })();

  // Selector de modelos (configurar) - abre settings
  modeSelect.addEventListener("dblclick", () => openSettings());

  // Barra de estado: actualizar router/rama/tokens/anillo periódicamente
  setInterval(updateStatusBar, 4000);

  // Adjuntar archivos
  attachBtn.addEventListener("click", () => filePicker.click());
  filePicker.addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) addAttachment(f);
    filePicker.value = "";
  });

  // Cerrar popovers con clic fuera
  window.addEventListener("click", (e) => {
    const modePop = document.getElementById("popover-mode");
    const modelPop = document.getElementById("popover-model");
    if (modePop && !modePop.contains(e.target) && !modeSelect.contains(e.target)) modePop.remove();
    if (modelPop && !modelPop.contains(e.target) && !autoFreeBtn.contains(e.target)) modelPop.remove();
  });

  // ---------- Errores controlados del proceso principal ----------
  if (ogApi.runtime && typeof ogApi.runtime.onError === "function") {
    ogApi.runtime.onError((payload) => {
      try {
        const m = payload && payload.message ? payload.message : "desconocido";
        createErrorMessage("Error controlado: " + esc(m));
      } catch (_) {}
    });
  }

  // ---------- Barra de actividad en vivo ----------
  if (ogApi.chat && typeof ogApi.chat.onActivity === "function") {
    ogApi.chat.onActivity((payload) => setActivity(payload));
  }

  // ---------- Telemetría Auto-Free por respuesta ----------
  if (ogApi.chat && typeof ogApi.chat.onMeta === "function") {
    ogApi.chat.onMeta((id, meta) => {
      if (id !== state.abortId) return;
      attachTelemetryBadge(id, meta);
    });
  }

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
    if (typeof text !== "string" || text.length === 0) return;
    const filtered = text
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "")
      .replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "");
    if (filtered.length === 0) return;
    ensureAgentAssistant(id);
    appendAgentText(id, filtered);
    scrollBottom();
  });
  ogApi.chat.onAgentToolCall((id, name, args, preview) => {
    createToolCallCard(id, name, args, preview);
  });
  ogApi.chat.onAgentToolResult((id, name, result) => {
    updateToolResult(id, name, result);
    removeToolConfirmCard(id);
    state.agentPendingId = null;
  });
  ogApi.chat.onAgentPlan((id, plan) => {
    createPlanCard(id, plan);
  });
  ogApi.chat.onAgentToolConfirm((id, name, args, preview) => {
    state.agentPendingId = id;
    createToolConfirmCard(id, name, args, preview);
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
    chip.innerHTML = `${thumb}<span class="chip-name"></span><button class="chip-remove" data-idx="${i}">×</button>`;
    const nameSpan = chip.querySelector(".chip-name");
    nameSpan.textContent = a.name;
    nameSpan.title = a.name;
    attachmentsEl.appendChild(chip);
  });
}

/* ============ Detener ejecución activa ============ */
function stopGeneration() {
  if (!state.streaming || !state.abortId || !state.ogApi) return;
  try {
    state.ogApi.chat.abort(state.abortId);
  } catch (_) {}
  removeToolConfirmCard(state.abortId);
  setActivity({ sessionId: state.abortId, phase: "cancelled", label: "Deteniendo", detail: "Cancelando solicitud..." });
}

/* ============ Envío de mensaje ============ */
async function sendMessage() {
  let streamingStarted = false;
  try {
    if (!state.ogApi) {
      createErrorMessage("API no disponible en el renderizador.");
      return;
    }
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

    const userText = text || `[${state.attachments.length} archivo(s) adjunto(s)]`;

    composerInput.value = "";
    composerInput.style.height = "auto";
    const sentAttachments = state.attachments.slice();
    state.attachments = [];
    renderAttachments();

    addMessage("user", userText);

    const historyMessages = [];
    messagesEl.querySelectorAll(".message").forEach((m) => {
      if (m.classList.contains("error-msg") || m.classList.contains("tool-card") || m.classList.contains("tool-confirm-card")) return;
      const role = m.classList.contains("user") ? "user" : "assistant";
      const contentEl = m.querySelector(".msg-content");
      const txt = contentEl ? contentEl.textContent.trim() : "";
      if (txt) historyMessages.push({ role, content: txt });
    });
    const messages = historyMessages.length > 0 ? historyMessages : [{ role: "user", content: userText }];

    let payloadModel = state.activeModel ? (state.activeModel.activeModel || "") : "";
    let payloadProfileId = state.activeModel ? state.activeModel.id : null;
    let useFree = Boolean(state.autoFree) || !state.activeModel;
    let tierPreference = state.autoFree ? (state.autoFree.tier || 1) : 1;

    const payload = {
      id: state.sessionId || crypto.randomUUID(),
      model: payloadModel,
      modelProfileId: payloadProfileId,
      useFree,
      tierPreference,
      messages,
      mode: state.mode,
      workspace: state.workspace,
      autoApprove: state.approvalMode === "auto",
      attachments: sentAttachments,
    };

    const tokens = Math.ceil((userText || "").length / 4);
    state.sessionTokens += tokens;
    updateConsumption();

    state.streaming = true;
    streamingStarted = true;
    state.abortId = payload.id;
    state.agentPendingId = null;
    sendBtn.classList.add("stop");
    sendBtn.textContent = "■";
    sendBtn.title = "Detener";
    sendBtn.setAttribute("aria-label", "Detener");

    const promise = state.ogApi.chat.agent(payload);

    promise.catch((err) => {
      finishStreaming(false, err && err.message ? err.message : String(err));
    });
  } catch (err) {
    try {
      createErrorMessage("Error al enviar: " + esc(err && err.message ? err.message : String(err)));
    } catch (_) {}
    if (streamingStarted) {
      try { finishStreaming(true); } catch (_) {}
    }
  } finally {
    // El ciclo de vida del streaming lo gobiernan los eventos agent:*; aquí no se limpia.
  }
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
    workspace: state.workspace || null,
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

export function updateBreadcrumb() {
  if (!tbTitle) return;
  tbTitle.textContent = "";
  const projectName = state.workspace ? (state.workspace.split(/[\\/]/).pop() || state.workspace) : null;
  let sessionTitle = state.sessionTitle;
  if (sessionTitle) {
    sessionTitle = String(sessionTitle);
    if (sessionTitle.includes("\u203a")) {
      sessionTitle = sessionTitle.split("\u203a").pop().trim();
    }
    if (projectName) {
      let guard = 0;
      while (sessionTitle && guard < 8 && (sessionTitle === projectName || sessionTitle.indexOf(projectName) === 0)) {
        sessionTitle = sessionTitle.slice(projectName.length).replace(/^[\s>\u203a]+/, "").trim();
        guard++;
      }
    }
  }
  if (projectName) {
    const icon = document.createElement("span");
    icon.className = "breadcrumb-icon";
    icon.appendChild(makeSvg("svg", { width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" }));
    icon.firstChild.appendChild(makeSvg("path", { d: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3-2 3z" }));
    tbTitle.appendChild(icon);
    const projSpan = document.createElement("span");
    projSpan.className = "breadcrumb-project";
    projSpan.textContent = projectName;
    tbTitle.appendChild(projSpan);
    if (sessionTitle && sessionTitle !== "Nuevo chat" && sessionTitle !== "Sin sesión" && sessionTitle !== projectName) {
      const sep = document.createElement("span");
      sep.className = "breadcrumb-sep";
      sep.textContent = "›";
      tbTitle.appendChild(sep);
      const convSpan = document.createElement("span");
      convSpan.className = "breadcrumb-conv";
      convSpan.textContent = sessionTitle;
      tbTitle.appendChild(convSpan);
    }
  } else {
    tbTitle.textContent = sessionTitle || "Sin sesión";
  }
  if (wlProjectEl) {
    if (projectName) {
      wlProjectEl.textContent = "Proyecto: " + projectName;
      wlProjectEl.style.display = "block";
    } else {
      wlProjectEl.textContent = "";
      wlProjectEl.style.display = "none";
    }
  }
}

export function setSessionTitle(title) {
  if (title == null) return;
  const t = String(title).replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);
  if (!t) return;
  state.sessionTitle = t;
  updateBreadcrumb();
}

export function loadSession(session) {
  state.sessionId = session.id;
  state.workspace = session.workspace || null;
  state.sessionTitle = session.title || "Nuevo chat";
  window._activeSessionId = session.id;
  updateBreadcrumb();
  resetActivity();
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
  state.sessionTitle = null;
  state.abortId = null;
  state.streaming = false;
  state.agentPendingId = null;
  state.attachments = [];
  state.sessionTokens = 0;
  resetActivity();
  updateConsumption();
  renderAttachments();
  messagesEl.innerHTML = "";
  welcomeEl.style.display = "flex";
  messagesWrap.classList.add("hidden");
  updateBreadcrumb();
}

/* ============ Renderizado de mensajes ============ */
function ensureAssistantMessage() {
  let el = messagesEl.querySelector(".streaming");
  if (!el) {
    el = document.createElement("div");
    el.className = "message assistant streaming";
    el.innerHTML = '<div class="msg-content"></div><div class="typing"><span></span><span></span><span></span></div>';
    addCopyButton(el, "");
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
    addCopyButton(el, "");
    messagesEl.appendChild(el);
    scrollBottom();
  }
  return el;
}

const lastMsgRender = new WeakMap();
const rawMsgText = new WeakMap();
const pendingMetaBySession = new Map();

function closeActiveAgentSegment(id) {
  const open = messagesEl.querySelector(`.agent-stream[data-id="${id}"]`);
  if (!open) return;
  const content = open.querySelector(".msg-content");
  if (content && rawMsgText.has(content)) {
    const raw = rawMsgText.get(content);
    if (raw && raw.length > 0) content.innerHTML = markdown(raw);
  }
  open.classList.remove("agent-stream");
  open.classList.add("agent-segment");
}

function throttledRender(content, text) {
  const now = Date.now();
  const last = lastMsgRender.get(content) || 0;
  if (now - last >= 60) {
    lastMsgRender.set(content, now);
    content.innerHTML = markdown(text);
  } else {
    content.textContent = text;
  }
}

function finalizeMessageRender() {
  messagesEl
    .querySelectorAll(".message.assistant:not(.tool-card):not(.tool-confirm-card):not(.plan-card):not(.error-msg) > .msg-content")
    .forEach((c) => {
      if (rawMsgText.has(c)) {
        const raw = rawMsgText.get(c);
        if (raw && raw.length > 0) c.innerHTML = markdown(raw);
      }
    });
}

function appendAssistantText(text) {
  if (typeof text !== "string" || text.length === 0) return;
  const el = ensureAssistantMessage();
  const content = el.querySelector(".msg-content");
  const typing = el.querySelector(".typing");
  if (typing) typing.remove();
  const nextRaw = (rawMsgText.get(content) || "") + text;
  rawMsgText.set(content, nextRaw);
  throttledRender(content, nextRaw);
  state.sessionTokensOut += Math.ceil(text.length / 4);
  updateConsumption();
  updateStatusBar();
  scrollBottom();
}

function appendAgentText(id, text) {
  if (typeof text !== "string" || text.length === 0) return;
  const el = ensureAgentAssistant(id);
  const content = el.querySelector(".msg-content");
  const nextRaw = (rawMsgText.get(content) || "") + text;
  rawMsgText.set(content, nextRaw);
  throttledRender(content, nextRaw);
  state.sessionTokensOut += Math.ceil(text.length / 4);
  updateConsumption();
  updateStatusBar();
  scrollBottom();
}

export function createErrorMessage(msg) {
  const div = document.createElement("div");
  div.className = "message assistant error-msg";
  div.innerHTML = `<div class="msg-content">${esc(msg)}</div>`;
  addCopyButton(div, msg);
  messagesEl.appendChild(div);
  scrollBottom();
  return div;
}

function addMessage(role, content) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.innerHTML = `<div class="msg-content">${markdown(content)}</div>`;
  addCopyButton(div, content);
  messagesEl.appendChild(div);
  scrollBottom();
}

function addCopyButton(msgEl, text) {
  const bar = document.createElement("div");
  bar.className = "msg-actions";
  const btn = document.createElement("button");
  btn.className = "msg-copy";
  btn.type = "button";
  btn.setAttribute("aria-label", "Copiar respuesta");
  btn.title = "Copiar";

  const icon = makeSvg("svg", { width: "15", height: "15", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" });
  icon.appendChild(makeSvg("rect", { x: "9", y: "9", width: "11", height: "11", rx: "2" }));
  icon.appendChild(makeSvg("path", { d: "M5 15V5a2 2 0 0 1 2-2h8" }));
  btn.appendChild(icon);

  const label = document.createElement("span");
  label.className = "msg-copy-label";
  label.textContent = "Copiar";
  btn.appendChild(label);

  const showCopied = () => {
    label.textContent = "Copiado";
    btn.setAttribute("aria-label", "Copiado");
    btn.title = "Copiado";
    window.setTimeout(() => {
      label.textContent = "Copiar";
      btn.setAttribute("aria-label", "Copiar respuesta");
      btn.title = "Copiar";
    }, 1500);
  };
  const fallbackCopy = (txt) => {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(txt).then(showCopied).catch(() => {});
      }
    } catch (_) {}
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const content = msgEl.querySelector(".msg-content");
    const txt = content ? content.textContent : (text || "");
    try {
      if (state.ogApi && state.ogApi.clipboard && typeof state.ogApi.clipboard.writeText === "function") {
        const p = state.ogApi.clipboard.writeText(txt);
        if (p && typeof p.then === "function") {
          p.then(showCopied).catch(() => fallbackCopy(txt));
        } else {
          showCopied();
        }
      } else {
        fallbackCopy(txt);
      }
    } catch (_) {
      fallbackCopy(txt);
    }
  });
  bar.appendChild(btn);
  msgEl.appendChild(bar);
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
  finalizeMessageRender();
  updateStatusBar();
  persistSession();
}

function finishAgentStream(aborted) {
  const finishedId = state.abortId;
  if (finishedId && pendingMetaBySession.has(finishedId)) {
    const meta = pendingMetaBySession.get(finishedId);
    pendingMetaBySession.delete(finishedId);
    renderTelemetryOnLastAssistant(finishedId, meta);
  }
  state.streaming = false;
  state.abortId = null;
  state.agentPendingId = null;
  sendBtn.classList.remove("stop");
  sendBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>';
  sendBtn.title = "Enviar";
  const streams = messagesEl.querySelectorAll(".agent-stream");
  streams.forEach((s) => s.classList.remove("agent-stream"));
  finalizeMessageRender();
  persistSession();
}

function persistSession() {
  if (!state.sessionId) return;
  const items = [];
  messagesEl.querySelectorAll(".message").forEach((m) => {
    const role = m.classList.contains("user") ? "user" : "assistant";
    const contentEl = m.querySelector(".msg-content");
    let content = contentEl ? contentEl.textContent : "";
    content = content.replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "").trim();
    if (content) items.push({ role, content });
  });
  let title = "Nuevo chat";
  const currentTitle = state.sessionTitle || "";
  if ((currentTitle === "Nuevo chat" || currentTitle === "Sin sesión" || !currentTitle) && items.length > 0) {
    const firstLine = items[0].content.split("\n")[0].replace(/^#+\s*/, "").replace(/[*_`>#-]/g, "").trim();
    title = firstLine.slice(0, 44) || "Nuevo chat";
  } else if (currentTitle && currentTitle !== "Sin sesión") {
    title = currentTitle;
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
    state.sessionTitle = title;
    refreshSessionList();
    updateBreadcrumb();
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
  state.approvalMode = (cfg && cfg.settings && cfg.settings.approvalMode === "auto") ? "auto" : "manual";
  updateModelLabel();
  updateAutoButtonLabel();
}

function updateModelLabel() {
  updateModePill();
}

function updateModePill() {
  if (modeLabelEl) modeLabelEl.textContent = state.mode;
  if (modeSelect) modeSelect.className = "mode-select";
}

function closePopover() {
  const p1 = document.getElementById("popover-mode");
  if (p1) p1.remove();
  const p2 = document.getElementById("popover-model");
  if (p2) p2.remove();
}

/* ---------- Helpers: tier, precio, formateo ---------- */
function tierLabel(tier, provider) {
  if (provider === "ollama") return "Local";
  const t = Number(tier);
  if (!Number.isFinite(t) || t < 1 || t > 3) return "T1";
  return `T${t}`;
}

function priceBadge(prompt, completion) {
  const p = Number(prompt || 0);
  const c = Number(completion || 0);
  const combined = p + c;
  if (combined === 0) return { label: "Free", cls: "popover-model-badge-free" };
  if (combined < 1.0) return { label: "$", cls: "popover-model-badge-dollar" };
  if (combined < 6.0) return { label: "$$", cls: "popover-model-badge-dollar2" };
  if (combined < 20.0) return { label: "$$$", cls: "popover-model-badge-dollar3" };
  return { label: "$$$+", cls: "popover-model-badge-dollar3p" };
}

function formatCompact(n) {
  const num = Number(n || 0);
  if (num >= 1000000) return (num / 1000000).toFixed(1) + "M";
  if (num >= 1000) return (num / 1000).toFixed(1) + "K";
  return String(Math.floor(num));
}

function clampPct(pct) {
  const v = Number(pct);
  if (!Number.isFinite(v)) return 0;
  return Math.min(Math.max(v, 0), 100);
}

/* ---------- Popover de modos (hacia arriba) ---------- */
function renderModePopover() {
  closePopover();
  const pop = document.createElement("div");
  pop.id = "popover-mode";
  pop.className = "popover-mode";

  const head = document.createElement("div");
  head.className = "popover-mode-head";
  head.textContent = "Modo de conversación";
  pop.appendChild(head);

  const modes = [
    { key: "Architect", label: "Architect", subtitle: "Solo lectura · Plan técnico estructurado", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><line x1="3" y1="10" x2="3" y2="14"/><line x1="10" y1="6.5" x2="14" y2="6.5"/></svg>', color: "#8B5CF6" },
    { key: "Code", label: "Code", subtitle: "Lectura, edición controlada y comandos", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 3L9 3 6 6l-3 3 5 5L4 21l5-5L19 12z"/></svg>', color: "#111827" },
    { key: "Debug", label: "Debug", subtitle: "Tests, linters, stacktraces y parches", icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><path d="M12 1a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3z"/><path d="M19 10v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/></svg>', color: "#EF4444" },
  ];

  for (const m of modes) {
    const item = document.createElement("div");
    item.className = "popover-mode-item" + (state.mode === m.key ? " active" : "");
    const ic = document.createElement("div");
    ic.className = "popover-mode-icon";
    ic.innerHTML = m.icon;
    ic.firstChild?.setAttribute("stroke", m.color);
    item.appendChild(ic);
    const lb = document.createElement("span");
    lb.textContent = m.label;
    item.appendChild(lb);
    const sub = document.createElement("span");
    sub.className = "popover-mode-subtitle";
    sub.textContent = m.subtitle || "";
    item.appendChild(sub);
    if (state.mode === m.key) {
      const ck = document.createElement("span");
      ck.className = "popover-mode-check";
      ck.textContent = "✓";
      item.appendChild(ck);
    }
    item.addEventListener("click", () => {
      state.mode = m.key;
      updateModePill();
      closePopover();
    });
    pop.appendChild(item);
  }

  modeSelect.appendChild(pop);
}

/* ---------- Popover de modelos 2 columnas (hacia arriba) ---------- */
async function renderModelPopover() {
  closePopover();

  // Cargar catálogo si no está cargado
  if (state.modelsCatalog.length === 0) {
    try {
      const res = await state.ogApi.models.catalog();
      if (res.ok && res.models) {
        state.modelsCatalog = res.models;
      }
    } catch (_) { state.modelsCatalog = []; }
  }

  const pop = document.createElement("div");
  pop.id = "popover-model";
  pop.className = "popover-model";

  // Cabecera: buscador + filtro precio
  const head = document.createElement("div");
  head.className = "popover-model-head";
  const search = document.createElement("input");
  search.type = "text";
  search.className = "popover-model-search";
  search.placeholder = "Buscar modelos...";
  head.appendChild(search);
  const priceSel = document.createElement("select");
  priceSel.className = "popover-model-price";
  const optAll = document.createElement("option"); optAll.value = "all"; optAll.textContent = "Todos";
  const optFree = document.createElement("option"); optFree.value = "free"; optFree.textContent = "Free";
  const opt1 = document.createElement("option"); opt1.value = "$"; opt1.textContent = "$";
  const opt2 = document.createElement("option"); opt2.value = "$$"; opt2.textContent = "$$";
  const opt3 = document.createElement("option"); opt3.value = "$$$"; opt3.textContent = "$$$";
  priceSel.appendChild(optAll); priceSel.appendChild(optFree); priceSel.appendChild(opt1); priceSel.appendChild(opt2); priceSel.appendChild(opt3);
  head.appendChild(priceSel);
  pop.appendChild(head);

  // Cuerpo: rail + columnas
  const body = document.createElement("div");
  body.className = "popover-model-body";

  // Rail izquierdo
  const rail = document.createElement("div");
  rail.className = "popover-model-rail";
  const railItems = [
    { key: "fav", icon: "★", label: "Favoritos" },
    { key: "auto", icon: "A", label: "Auto / Todos" },
    { key: "openrouter", icon: "O", label: "OpenRouter" },
    { key: "groqgemini", icon: "G", label: "Groq / Gemini" },
    { key: "local", icon: "L", label: "Local" },
  ];
  let selectedRail = "auto";
  for (const ri of railItems) {
    const btn = document.createElement("div");
    btn.className = "popover-model-rail-item" + (selectedRail === ri.key ? " active" : "");
    btn.textContent = ri.icon;
    btn.title = ri.label;
    btn.addEventListener("click", () => {
      selectedRail = ri.key;
      rail.querySelectorAll(".popover-model-rail-item").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderCols(cols, search.value, priceSel.value);
    });
    rail.appendChild(btn);
  }
  body.appendChild(rail);

  // Columnas derecha
  const cols = document.createElement("div");
  cols.className = "popover-model-cols";
  body.appendChild(cols);
  pop.appendChild(body);

  function renderCols(container, query, priceFilter) {
    container.innerHTML = "";
    const items = state.modelsCatalog.filter((m) => {
      const name = String(m.name || m.id || "").toLowerCase();
      const q = String(query || "").toLowerCase();
      if (q && !name.includes(q)) return false;
      const badge = priceBadge(m.pricing?.prompt, m.pricing?.completion);
      if (priceFilter === "free" && badge.label !== "Free") return false;
      if (priceFilter === "$" && badge.label !== "$") return false;
      if (priceFilter === "$$" && badge.label !== "$$") return false;
      if (priceFilter === "$$$" && badge.label !== "$$$") return false;
      return true;
    });

    // Sección Auto models
    const secAuto = document.createElement("div");
    secAuto.className = "popover-model-section";
    const secAutoTitle = document.createElement("div");
    secAutoTitle.className = "popover-model-section-title";
    secAutoTitle.textContent = "Auto models";
    secAuto.appendChild(secAutoTitle);
    const autoList = document.createElement("div");
    autoList.className = "popover-model-list";
    const autoModes = [
      { key: "free", label: "Auto Free", sub: "Free", tier: "T1", badge: priceBadge(0, 0) },
      { key: "efficient", label: "Auto Efficient", sub: "$", tier: "T2", badge: priceBadge(0.5, 0.5) },
      { key: "balanced", label: "Auto Balanced", sub: "$$", tier: "T2", badge: priceBadge(2.0, 2.0) },
      { key: "frontier", label: "Auto Frontier", sub: "$$$", tier: "T1", badge: priceBadge(15.0, 15.0) },
      { key: "small", label: "Auto Small", sub: "$", tier: "T3", badge: priceBadge(0.2, 0.2) },
    ];
    for (const am of autoModes) {
      const row = document.createElement("div");
      row.className = "popover-model-row";
      const name = document.createElement("span");
      name.className = "popover-model-row-name";
      name.textContent = am.label;
      row.appendChild(name);
      const sub = document.createElement("span");
      sub.className = "popover-model-row-badge " + am.badge.cls;
      sub.textContent = am.badge.label;
      row.appendChild(sub);
      const tier = document.createElement("span");
      tier.className = "popover-model-row-badge";
      tier.style.background = "#E5E7EB";
      tier.style.color = "#111827";
      tier.textContent = am.tier;
      row.appendChild(tier);
      const actions = document.createElement("div");
      actions.className = "popover-model-row-actions";
      const info = document.createElement("button");
      info.className = "popover-model-btn-info";
      info.textContent = "ⓘ";
      info.title = "Detalle";
      actions.appendChild(info);
      const fav = document.createElement("button");
      fav.className = "popover-model-btn-fav";
      fav.textContent = state.favModels.has("auto:" + am.key) ? "★" : "☆";
      fav.title = "Favorito";
      fav.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.favModels.has("auto:" + am.key)) state.favModels.delete("auto:" + am.key);
        else state.favModels.add("auto:" + am.key);
        fav.textContent = state.favModels.has("auto:" + am.key) ? "★" : "☆";
        fav.classList.toggle("active", state.favModels.has("auto:" + am.key));
      });
      actions.appendChild(fav);
      row.appendChild(actions);
      row.addEventListener("click", (e) => {
        if (e.target.closest(".popover-model-btn-info") || e.target.closest(".popover-model-btn-fav")) return;
        if (am.key !== "free") {
          const provMap = { efficient: "groq", balanced: "openrouter", frontier: "openrouter", small: "groq" };
          const prov = provMap[am.key] || "openrouter";
          if (!hasProviderKey(prov)) {
            showBillingModal(prov, BILLING_PROVIDER_NAMES[prov] || prov);
            return;
          }
        }
        state.autoFree = { tier: Number(am.tier.replace("T", "") || 1), modelId: am.key, provider: "auto" };
        state.autoFreeTier = am.tier;
        state.autoFreeModelName = am.label;
        state.autoFreeProvider = "auto";
        updateAutoFreeUI();
        closePopover();
      });
      autoList.appendChild(row);
    }
    secAuto.appendChild(autoList);
    container.appendChild(secAuto);

    // Sección Catálogo
    const secCat = document.createElement("div");
    secCat.className = "popover-model-section";
    const secCatTitle = document.createElement("div");
    secCatTitle.className = "popover-model-section-title";
    secCatTitle.textContent = "Catálogo de modelos";
    secCat.appendChild(secCatTitle);
    const catList = document.createElement("div");
    catList.className = "popover-model-list";
    for (const m of items) {
      const row = document.createElement("div");
      row.className = "popover-model-row";
      const badge = priceBadge(m.pricing?.prompt, m.pricing?.completion);
      const name = document.createElement("span");
      name.className = "popover-model-row-name";
      name.textContent = m.name || m.id || "Desconocido";
      row.appendChild(name);
      const b = document.createElement("span");
      b.className = "popover-model-row-badge " + badge.cls;
      b.textContent = badge.label;
      row.appendChild(b);
      const tier = document.createElement("span");
      tier.className = "popover-model-row-badge";
      tier.style.background = "#E5E7EB";
      tier.style.color = "#111827";
      tier.textContent = tierLabel(m.tier, m.provider);
      row.appendChild(tier);
      const actions = document.createElement("div");
      actions.className = "popover-model-row-actions";
      const info = document.createElement("button");
      info.className = "popover-model-btn-info";
      info.textContent = "ⓘ";
      info.title = "Detalle";
      actions.appendChild(info);
      const favKey = m.id || m.name;
      const fav = document.createElement("button");
      fav.className = "popover-model-btn-fav";
      fav.textContent = state.favModels.has(favKey) ? "★" : "☆";
      fav.title = "Favorito";
      fav.addEventListener("click", (e) => {
        e.stopPropagation();
        if (state.favModels.has(favKey)) state.favModels.delete(favKey);
        else state.favModels.add(favKey);
        fav.textContent = state.favModels.has(favKey) ? "★" : "☆";
        fav.classList.toggle("active", state.favModels.has(favKey));
      });
      actions.appendChild(fav);
      row.appendChild(actions);
      row.addEventListener("click", () => {
        const badge = priceBadge(m.pricing?.prompt, m.pricing?.completion);
        const isPaid = badge.label !== "Free";
        const provider = m.provider || "openrouter";
        if (isPaid && !hasProviderKey(provider)) {
          showBillingModal(provider, BILLING_PROVIDER_NAMES[provider] || provider);
          return;
        }
        state.autoFree = { tier: Number(m.tier) || 2, modelId: m.id || m.name, provider: provider };
        state.autoFreeTier = tierLabel(m.tier, m.provider);
        state.autoFreeModelName = m.name || m.id;
        state.autoFreeProvider = provider;
        updateAutoFreeUI();
        closePopover();
      });
      catList.appendChild(row);
    }
    secCat.appendChild(catList);
    container.appendChild(secCat);
  }

  renderCols(cols, "", "all");

  autoFreeBtn.appendChild(pop);

  search.addEventListener("input", () => renderCols(cols, search.value, priceSel.value));
  priceSel.addEventListener("change", () => renderCols(cols, search.value, priceSel.value));

  window.addEventListener("click", function closeOnOutside(e) {
    if (!pop.contains(e.target) && e.target !== autoFreeBtn) {
      pop.remove();
      window.removeEventListener("click", closeOnOutside);
    }
  }, { once: true });
}

async function updateStatusBar() {
  if (!sbTokensIn || !sbTokensOut || !sbCost || !sbContextRing) return;
  try {
    const res = await state.ogApi.changes.branch({ workspace: state.workspace });
    const sbBranch = document.getElementById("sb-branch");
    if (sbBranch) sbBranch.textContent = (res && res.ok) ? (res.branch || "—") : "—";
  } catch (_) {
    const sbBranch = document.getElementById("sb-branch");
    if (sbBranch) sbBranch.textContent = "—";
  }
  sbCost.textContent = "$0.00";
  sbTokensIn.textContent = formatCompact(state.sessionTokens);
  sbTokensOut.textContent = formatCompact(state.sessionTokensOut);

  // Anillo de contexto: acotado [0,100]
  const pct = clampPct(state.contextPct);
  const circle = sbContextRing.querySelector(".status-ring-fill");
  if (circle) {
    const offset = 56 * (1 - pct / 100);
    circle.style.strokeDashoffset = String(offset);
  }
}

function showNoFreeProviderNotice() {
  const existing = messagesEl.querySelector(".no-free-notice");
  if (existing) return;
  const div = document.createElement("div");
  div.className = "message assistant error-msg no-free-notice";
  const content = document.createElement("div");
  content.className = "msg-content";
  const txt = document.createElement("div");
  txt.style.marginBottom = "8px";
  txt.textContent = "NO_FREE_KEYS_CONFIGURED: No hay ninguna clave API gratuita configurada. Ingresa al menos una clave gratuita (recomendado: OpenRouter, Google AI Studio o Cerebras) en Configuración → Auto-Free & Salud de Proveedores.";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-primary btn-sm";
  btn.textContent = "Configurar clave gratuita ($0)";
  btn.addEventListener("click", () => {
    openSettings("aiProviders");
  });
  content.appendChild(txt);
  content.appendChild(btn);
  div.appendChild(content);
  messagesEl.appendChild(div);
  scrollBottom();
}

function updateAutoFreeUI() {
  if (!state.autoFree) {
    autoFreeBtn.classList.remove("active");
    autoFreeBtn.title = "Auto Free (desactivado)";
    updateAutoButtonLabel();
    updateStatusBar();
    return;
  }
  autoFreeBtn.classList.add("active");
  autoFreeBtn.title = "Auto Free · $0.00";
  updateAutoButtonLabel();
  updateStatusBar();
}

function normalizeTierLabel(tier, provider) {
  const valid = ["T1", "T2", "T3", "Local"];
  if (provider === "ollama") return "Local";
  if (valid.includes(String(tier))) return tier;
  const t = Number(tier);
  if (Number.isFinite(t) && t >= 1 && t <= 3) return `T${t}`;
  return "T1";
}

function updateAutoButtonLabel() {
  if (!cbAutoBtn || !cbAutoLabel) return;
  cbAutoLabel.textContent = state.approvalMode === "manual" ? "Manual ▾" : "Auto ▾";
  cbAutoBtn.title = `Modo de permisos: ${state.approvalMode === "manual" ? "Manual" : "Auto"}`;
  cbAutoBtn.classList.toggle("active", state.approvalMode === "auto");
}

/* ---------- Billing: pasarela de pago oficial ---------- */
const BILLING_PROVIDER_NAMES = {
  openrouter: "OpenRouter",
  groq: "Groq",
  gemini: "Gemini",
  google_aistudio: "Google AI Studio",
};

function hasProviderKey(providerId) {
  if (!providerId) return false;
  const models = state.models || [];
  return models.some((m) => m.provider === providerId && Boolean(m.hasApiKey || m.configured || m.apiKey));
}

function showBillingModal(providerId, providerName) {
  const existing = document.getElementById("billing-modal");
  if (existing) existing.remove();

  const modal = document.createElement("div");
  modal.id = "billing-modal";
  modal.className = "modal";
  modal.style.display = "flex";

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  modal.appendChild(backdrop);

  const panel = document.createElement("div");
  panel.className = "modal-panel";
  panel.style.width = "520px";

  const head = document.createElement("div");
  head.className = "modal-head";
  const h3 = document.createElement("h3");
  h3.textContent = "Llave de pago requerida";
  head.appendChild(h3);
  const close = document.createElement("button");
  close.className = "mb-close";
  close.textContent = "✕";
  close.title = "Cerrar";
  head.appendChild(close);
  panel.appendChild(head);

  const body = document.createElement("div");
  body.className = "modal-body";
  body.style.padding = "26px 22px";
  const msg = document.createElement("div");
  msg.style.marginBottom = "18px";
  msg.style.fontSize = "14px";
  msg.style.color = "var(--text)";
  msg.textContent = `El modelo seleccionado requiere una llave de pago de ${providerName}. Configura una llave activa o abre la pasarela oficial.`;
  body.appendChild(msg);

  const hint = document.createElement("div");
  hint.className = "mb-hint";
  hint.textContent = "La llave se guarda cifrada localmente con safeStorage y nunca sale de este equipo.";
  body.appendChild(hint);
  panel.appendChild(body);

  const foot = document.createElement("div");
  foot.className = "modal-foot";
  foot.style.justifyContent = "flex-end";
  const btnSettings = document.createElement("button");
  btnSettings.className = "btn btn-ghost";
  btnSettings.type = "button";
  btnSettings.textContent = "Ingresar llave activa";
  btnSettings.addEventListener("click", () => {
    modal.remove();
    openSettings();
  });
  const btnPortal = document.createElement("button");
  btnPortal.className = "btn btn-primary";
  btnPortal.type = "button";
  btnPortal.textContent = `Ir a pasarela de pago de ${providerName}`;
  btnPortal.addEventListener("click", async () => {
    modal.remove();
    try {
      await state.ogApi.billing.openProvider(providerId);
    } catch (_) {}
  });
  foot.appendChild(btnSettings);
  foot.appendChild(btnPortal);
  panel.appendChild(foot);
  modal.appendChild(panel);

  close.addEventListener("click", () => modal.remove());
  backdrop.addEventListener("click", () => modal.remove());

  document.body.appendChild(modal);
}

function renderPermissionsPopover() {
  closePopover();
  const pop = document.createElement("div");
  pop.id = "popover-permissions";
  pop.className = "popover-permissions";

  const head = document.createElement("div");
  head.className = "popover-permissions-head";
  head.textContent = "Modo de permisos";
  pop.appendChild(head);

  const items = [
    { key: "auto", label: "Auto", desc: "Ejecuta acciones seguras sin confirmación paso a paso" },
    { key: "manual", label: "Manual", desc: "Pide aprobación antes de comandos y cambios" },
  ];

  for (const it of items) {
    const item = document.createElement("div");
    item.className = `popover-permission-item${state.approvalMode === it.key ? " active" : ""}`;
    item.type = "button";
    const name = document.createElement("span");
    name.textContent = it.label;
    item.appendChild(name);
    const desc = document.createElement("span");
    desc.className = "popover-permission-desc";
    desc.textContent = it.desc;
    item.appendChild(desc);
    const ck = document.createElement("span");
    ck.className = "popover-permission-check";
    ck.textContent = "✓";
    item.appendChild(ck);
    item.addEventListener("click", () => {
      state.approvalMode = it.key;
      updateAutoButtonLabel();
      saveSettings();
      closePopover();
    });
    pop.appendChild(item);
  }

  cbAutoBtn.appendChild(pop);

  const removeOnOutside = (e) => {
    if (!pop.contains(e.target) && e.target !== cbAutoBtn) {
      pop.remove();
      window.removeEventListener("click", removeOnOutside);
      window.removeEventListener("keydown", onKey);
    }
  };
  const onKey = (e) => { if (e.key === "Escape") { pop.remove(); window.removeEventListener("click", removeOnOutside); window.removeEventListener("keydown", onKey); } };
  window.addEventListener("click", removeOnOutside);
  window.addEventListener("keydown", onKey);
}

function saveSettings() {
  try {
    if (state.ogApi && state.ogApi.settings) {
      state.ogApi.settings.update({ ...state.config, settings: { ...(state.config && state.config.settings || {}), approvalMode: state.approvalMode } });
    }
  } catch (_) {}
}

function updateConsumption() {
  const pct = clampPct(state.sessionTokens / state.SESSION_TOKEN_LIMIT * 100);
  state.contextPct = pct;
  updateStatusBar();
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
  const clean = typeof planText === "string" ? planText.replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "").trim() : "";
  const card = document.createElement("div");
  card.className = "message assistant plan-card";
  card.dataset.id = id;
  const content = document.createElement("div");
  content.className = "msg-content";
  const header = document.createElement("div");
  header.className = "plan-header";
  header.textContent = "Plan generado (modo Plan)";
  content.appendChild(header);
  const body = document.createElement("div");
  body.className = "plan-body";
  body.innerHTML = markdown(clean);
  content.appendChild(body);
  const actions = document.createElement("div");
  actions.className = "plan-actions";
  const approveBtn = document.createElement("button");
  approveBtn.className = "btn btn-primary plan-approve";
  approveBtn.dataset.id = id;
  approveBtn.textContent = "Aprobar y ejecutar";
  actions.appendChild(approveBtn);
  const rejectBtn = document.createElement("button");
  rejectBtn.className = "btn btn-ghost plan-reject";
  rejectBtn.dataset.id = id;
  rejectBtn.textContent = "Descartar";
  actions.appendChild(rejectBtn);
  content.appendChild(actions);
  card.appendChild(content);
  messagesEl.appendChild(card);
  scrollBottom();
  return card;
}

/* ---------- Telemetría discreta por respuesta (Proveedor · Modelo · Latencia + Failover) ---------- */
function renderTelemetryOnLastAssistant(id, meta) {
  if (!meta || (!meta.providerUsed && !(meta.failoverTrace && meta.failoverTrace.length))) return;
  const openStream = messagesEl.querySelector(`.agent-stream[data-id="${id}"]`) || messagesEl.querySelector(".message.assistant.streaming");
  let msgEl = openStream;
  if (!msgEl) {
    const segments = messagesEl.querySelectorAll(`.agent-segment[data-id="${id}"]`);
    msgEl = segments.length ? segments[segments.length - 1] : null;
  }
  if (!msgEl) return;

  const existing = msgEl.querySelector(".msg-telemetry-wrap");
  if (existing) existing.remove();

  const wrap = document.createElement("div");
  wrap.className = "msg-telemetry-wrap";

  const badge = document.createElement("div");
  badge.className = "msg-telemetry-badge";
  const prov = meta.providerUsed || "auto-free";
  const mod = meta.modelUsed || "—";
  const lat = Number.isFinite(meta.latencyMs) ? `${meta.latencyMs} ms` : "—";
  badge.textContent = `${prov} · ${mod} · ${lat}`;
  wrap.appendChild(badge);

  const trace = Array.isArray(meta.failoverTrace) ? meta.failoverTrace : [];
  if (trace.length > 0) {
    const details = document.createElement("details");
    details.className = "msg-failover-details";
    const summary = document.createElement("summary");
    summary.textContent = `Failover (${trace.length} salto${trace.length > 1 ? "s" : ""})`;
    details.appendChild(summary);

    const list = document.createElement("div");
    list.className = "msg-failover-list";
    for (const hop of trace) {
      const row = document.createElement("div");
      row.className = "msg-failover-item";
      row.textContent = `${hop.provider || "?"} · ${hop.model || "?"} · HTTP ${hop.status || 0} · ${hop.reason || "ERROR"} (${hop.latencyMs || 0} ms)`;
      list.appendChild(row);
    }
    details.appendChild(list);
    wrap.appendChild(details);
  }

  const actionsBar = msgEl.querySelector(".msg-actions");
  if (actionsBar) msgEl.insertBefore(wrap, actionsBar);
  else msgEl.appendChild(wrap);
}

function attachTelemetryBadge(id, meta) {
  if (!meta || (!meta.providerUsed && !(meta.failoverTrace && meta.failoverTrace.length))) return;
  pendingMetaBySession.set(id, meta);
  const openStream = messagesEl.querySelector(`.agent-stream[data-id="${id}"]`) || messagesEl.querySelector(".message.assistant.streaming");
  if (openStream) {
    renderTelemetryOnLastAssistant(id, meta);
  }
}

function renderDiffElement(diffText) {
  const pre = document.createElement("pre");
  pre.className = "tool-diff tool-diff-pre";
  const lines = String(diffText || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const span = document.createElement("span");
    span.className = "tool-diff-line";
    if (line.startsWith("+") && !line.startsWith("+++")) span.classList.add("tool-diff-add");
    else if (line.startsWith("-") && !line.startsWith("---")) span.classList.add("tool-diff-del");
    else if (line.startsWith("@@")) span.classList.add("tool-diff-hunk");
    else if (line.startsWith("---") || line.startsWith("+++")) span.classList.add("tool-diff-file");
    span.textContent = line;
    pre.appendChild(span);
    if (i < lines.length - 1) {
      pre.appendChild(document.createTextNode("\n"));
    }
  }
  return pre;
}

function toolDisplayLabel(toolName, args) {
  const a = args || {};
  switch (toolName) {
    case "list_files": return `list_files · ${a.path || "."}`;
    case "read_file": return `read_file · ${a.path || ""}${a.start_line ? ` (L${a.start_line}-${a.end_line || ""})` : ""}`;
    case "search_in_files": return `search_in_files · "${a.query || a.pattern || ""}" en ${a.path || "."}`;
    case "write_file": return `write_file · ${a.path || ""}`;
    case "edit_file_block": return `edit_file_block · ${a.path || ""}`;
    case "run_command": return `run_command · ${a.command || ""}`;
    case "attempt_completion": return "attempt_completion";
    default: return `${toolName}`;
  }
}

export function createToolCallCard(id, toolName, args, preview) {
  // Cerrar segmento de texto previo para mantener orden cronológico estricto antes del cierre
  closeActiveAgentSegment(id);

  const card = document.createElement("div");
  card.className = "message assistant tool-card streaming";
  card.dataset.id = id;
  card.dataset.tool = escAttr(toolName);

  const body = document.createElement("div");
  body.className = "tool-card-body";

  const headerBar = document.createElement("div");
  headerBar.className = "tool-header-bar";
  const titleEl = document.createElement("div");
  titleEl.className = "tool-header";
  titleEl.textContent = toolDisplayLabel(toolName, args);
  const statusEl = document.createElement("span");
  statusEl.className = "tool-status tool-status-badge tool-status-pending";
  statusEl.textContent = "Pendiente";
  headerBar.appendChild(titleEl);
  headerBar.appendChild(statusEl);
  body.appendChild(headerBar);

  const argsPre = document.createElement("pre");
  argsPre.className = "tool-args";
  argsPre.textContent = JSON.stringify(args || {}, null, 2).slice(0, 1800);
  body.appendChild(argsPre);

  if (preview && preview.diff) {
    body.appendChild(renderDiffElement(preview.diff));
  }

  card.appendChild(body);
  messagesEl.appendChild(card);
  scrollBottom();
  return card;
}

export function updateToolResult(id, toolName, result) {
  const cards = messagesEl.querySelectorAll(`.tool-card[data-id="${id}"][data-tool="${escAttr(toolName)}"]`);
  let card = cards.length ? cards[cards.length - 1] : null;
  if (!card) {
    card = createToolCallCard(id, toolName, {});
  }
  const status = card.querySelector(".tool-status");
  const ok = result && result.ok !== false;
  const rejected = Boolean(result && result.rejected);
  if (status) {
    status.className = "tool-status tool-status-badge " + (ok ? "tool-status-ok" : rejected ? "tool-status-rejected" : "tool-status-err");
    status.textContent = ok ? "✓ Completado" : rejected ? "Rechazado" : "Error";
  }

  const body = card.querySelector(".tool-card-body");
  if (body) {
    if (result && result.diff && !body.querySelector(".tool-diff-pre")) {
      body.appendChild(renderDiffElement(result.diff));
    }
    const details = document.createElement("details");
    details.className = "tool-result-details";
    const summary = document.createElement("summary");
    summary.className = "tool-result-summary";
    summary.textContent = ok ? "Resultado:" : rejected ? "Rechazado:" : "Error:";
    details.appendChild(summary);

    const pre = document.createElement("pre");
    pre.className = "tool-result-pre";
    const serialized = (() => {
      try { return JSON.stringify(result, null, 2); } catch (_) { return String(result); }
    })();
    pre.textContent = serialized.length > 3000 ? serialized.slice(0, 3000) + "\n... [truncado en UI]" : serialized;
    details.appendChild(pre);
    body.appendChild(details);
  }
  card.classList.remove("streaming");
  scrollBottom();
}

export function createToolConfirmCard(id, toolName, args, preview) {
  removeToolConfirmCard(id);
  const card = document.createElement("div");
  card.className = "message assistant tool-confirm-card";
  card.dataset.id = id;

  const body = document.createElement("div");
  body.className = "tool-card-body";

  const headerBar = document.createElement("div");
  headerBar.className = "tool-header-bar";
  const header = document.createElement("div");
  header.className = "tool-header";
  header.textContent = `Aprobación requerida · ${toolDisplayLabel(toolName, args)}`;
  const badge = document.createElement("span");
  badge.className = "tool-status-badge tool-status-pending";
  badge.textContent = "Pendiente";
  headerBar.appendChild(header);
  headerBar.appendChild(badge);
  body.appendChild(headerBar);

  if (preview && preview.diff) {
    body.appendChild(renderDiffElement(preview.diff));
  } else {
    const pre = document.createElement("pre");
    pre.className = "tool-args";
    pre.textContent = JSON.stringify(args || {}, null, 2).slice(0, 2000);
    body.appendChild(pre);
  }

  const actions = document.createElement("div");
  actions.className = "tool-actions";
  const btnApprove = document.createElement("button");
  btnApprove.type = "button";
  btnApprove.className = "btn btn-primary tool-confirm-yes";
  btnApprove.dataset.id = id;
  btnApprove.textContent = "Aprobar";

  const btnReject = document.createElement("button");
  btnReject.type = "button";
  btnReject.className = "btn btn-ghost tool-confirm-no";
  btnReject.dataset.id = id;
  btnReject.textContent = "Rechazar";

  actions.appendChild(btnApprove);
  actions.appendChild(btnReject);
  body.appendChild(actions);

  card.appendChild(body);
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
