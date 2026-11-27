const PRESETS = [
  { id: "ollama", name: "Ollama (local)", url: "http://localhost:11434/v1" },
  { id: "lmstudio", name: "LM Studio (local)", url: "http://localhost:1234/v1" },
  { id: "vllm", name: "vLLM / Servidor propio", url: "" },
  { id: "openai", name: "OpenAI", url: "https://api.openai.com/v1" },
  { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { id: "gemini", name: "Google Gemini (OpenAI compat)", url: "https://generativelanguage.googleapis.com/v1beta/openai/" },
  { id: "groq", name: "Groq", url: "https://api.groq.com/openai/v1" },
  { id: "deepseek", name: "DeepSeek", url: "https://api.deepseek.com/v1" },
  { id: "anthropic", name: "Anthropic (nativa/compat)", url: "https://api.anthropic.com/v1" },
  { id: "custom", name: "Personalizado (Base URL)", url: "" },
];

let ogApi = null;
let cb = null;

export async function openModelManager(api, { onChange }) {
  ogApi = api;
  cb = onChange;
  const modal = document.getElementById("model-modal");
  const backdrop = document.getElementById("mb-backdrop");
  const closeBtn = document.getElementById("mb-close");
  const doneBtn = document.getElementById("mb-done");

  const cfg = await ogApi.config.get();
  renderPresets(cfg);
  renderProfiles(cfg);

  document.getElementById("mb-presets").addEventListener("click", onPresetClick);
  document.getElementById("mb-profiles").addEventListener("click", onProfileAction);

  const open = () => { modal.style.display = "flex"; };
  const close = () => { modal.style.display = "none"; teardown(); };

  closeBtn.addEventListener("click", close);
  doneBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });

  open();

  function teardown() {
    document.getElementById("mb-presets").removeEventListener("click", onPresetClick);
    document.getElementById("mb-profiles").removeEventListener("click", onProfileAction);
  }

  async function onPresetClick(e) {
    const preset = e.target.closest(".preset");
    if (!preset) return;
    const id = preset.dataset.id;
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;

    const cfg = await ogApi.config.get();
    const exists = cfg.models.find((m) => m.id === id);
    const model = {
      id: exists ? `${id}-${Date.now()}` : id,
      name: p.name,
      provider: id,
      baseUrl: p.url,
      apiKey: exists ? exists.apiKey : "",
      models: [],
      activeModel: null,
    };
    const idx = cfg.models.findIndex((m) => m.id === id);
    if (idx >= 0 && !exists) cfg.models.splice(idx, 1, model);
    else if (!exists) cfg.models.push(model);
    await ogApi.config.set(cfg);
    renderProfiles(cfg);
    if (cb) cb(cfg);
  }

  async function onProfileAction(e) {
    const row = e.target.closest(".profile-item");
    if (!row) return;
    const id = row.dataset.id;
    const cfg = await ogApi.config.get();
    const model = cfg.models.find((m) => m.id === id);
    if (!model) return;

    if (e.target.classList.contains("act-detect")) {
      await detectModels(model, cfg);
    } else if (e.target.classList.contains("act-test")) {
      await testConnection(model);
    } else if (e.target.classList.contains("act-edit")) {
      await editModel(model, cfg);
    } else if (e.target.classList.contains("act-dup")) {
      await duplicateModel(model, cfg);
    } else if (e.target.classList.contains("act-del")) {
      await deleteModel(id, cfg);
    } else if (e.target.classList.contains("act-active")) {
      cfg.activeModelId = id;
      await ogApi.config.set(cfg);
      renderProfiles(cfg);
      if (cb) cb(cfg);
    }
  }

  async function detectModels(model, cfg) {
    const btn = document.querySelector(`[data-id="${model.id}"].act-detect`);
    const orig = btn.textContent;
    btn.textContent = "Detectando...";
    btn.disabled = true;
    try {
      const res = await ogApi.models.list({ baseUrl: model.baseUrl, apiKey: model.apiKey });
      const list = res.ok ? res.models : [];
      const m = cfg.models.find((x) => x.id === model.id);
      if (m) {
        m.models = list;
        m.activeModel = list[0] || null;
      }
      await ogApi.config.set(cfg);
      renderProfiles(cfg);
      if (cb) cb(cfg);
      showToast(`Se detectaron ${list.length} modelo(s)`);
    } catch (err) {
      showToast("Error al detectar modelos");
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  }

  async function testConnection(model) {
    const btn = document.querySelector(`[data-id="${model.id}"].act-test`);
    const orig = btn.textContent;
    btn.textContent = "Probando...";
    btn.disabled = true;
    try {
      const start = Date.now();
      const res = await ogApi.models.test({ baseUrl: model.baseUrl, apiKey: model.apiKey });
      const ms = Date.now() - start;
      if (res.ok) showToast(`Conexi\u00f3n OK (${res.ms || ms} ms)`);
      else showToast(`Error: ${res.error}`);
    } catch (err) {
      showToast("Error probando conexi\u00f3n");
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  }

  async function editModel(model, cfg) {
    const name = prompt("Nombre del perfil:", model.name);
    if (!name) return;
    const baseUrl = prompt("Base URL:", model.baseUrl);
    if (baseUrl === null) return;
    const apiKey = prompt("API Key (dejar vac\u00edo si no aplica):", model.apiKey || "");
    if (apiKey === null) return;
    const m = cfg.models.find((x) => x.id === model.id);
    if (m) {
      m.name = name;
      m.baseUrl = baseUrl;
      m.apiKey = apiKey;
      m.models = [];
      m.activeModel = null;
    }
    await ogApi.config.set(cfg);
    renderProfiles(cfg);
    if (cb) cb(cfg);
  }

  async function duplicateModel(model, cfg) {
    const copy = { ...model, id: `${model.id}-copy-${Date.now()}`, name: `${model.name} (copia)` };
    cfg.models.push(copy);
    await ogApi.config.set(cfg);
    renderProfiles(cfg);
    if (cb) cb(cfg);
  }

  async function deleteModel(id, cfg) {
    if (!confirm("Eliminar este perfil de modelo?")) return;
    cfg.models = cfg.models.filter((m) => m.id !== id);
    if (cfg.activeModelId === id) cfg.activeModelId = null;
    await ogApi.config.set(cfg);
    renderProfiles(cfg);
    if (cb) cb(cfg);
  }
}

function renderPresets(cfg) {
  const grid = document.getElementById("mb-presets");
  grid.innerHTML = "";
  const configuredIds = new Set((cfg.models || []).map((m) => m.provider));
  for (const p of PRESETS) {
    const el = document.createElement("div");
    el.className = "preset";
    el.dataset.id = p.id;
    el.innerHTML = `
      <div class="p-name">${esc(p.name)}</div>
      <div class="p-url">${esc(p.url || "—")}</div>
    `;
    if (configuredIds.has(p.id)) {
      el.style.opacity = "0.55";
      el.style.cursor = "default";
      el.title = "Ya configurado";
    }
    grid.appendChild(el);
  }
}

function renderProfiles(cfg) {
  const list = document.getElementById("mb-profiles");
  list.innerHTML = "";
  const models = cfg.models || [];
  if (!models.length) {
    list.innerHTML = '<div style="padding:10px 14px;color:var(--text-muted);font-size:12px">No hay perfiles configurados.</div>';
    return;
  }
  for (const m of models) {
    const el = document.createElement("div");
    el.className = "profile-item";
    el.dataset.id = m.id;
    const active = cfg.activeModelId === m.id;
    const n = m.models.length;
    el.innerHTML = `
      <div class="p-name">${esc(m.name)} ${active ? '<span style="color:var(--sb-accent);font-size:11px">(activo)</span>' : ""}</div>
      <div class="p-url">${esc(m.baseUrl || "—")} ${n ? `<span style="color:var(--text-muted)">· ${n} modelo(s)</span>` : ""}</div>
      <div class="p-actions">
        <button class="iconbtn-sm act-active" title="${active ? "Desactivar" : "Activar"}">${active ? "✓" : "⚡"}</button>
        <button class="iconbtn-sm act-detect" title="Detectar modelos">⟳</button>
        <button class="iconbtn-sm act-test" title="Probar conexi\u00f3n">⌁</button>
        <button class="iconbtn-sm act-edit" title="Editar">✎</button>
        <button class="iconbtn-sm act-dup" title="Duplicar">📋</button>
        <button class="iconbtn-sm act-del danger" title="Eliminar">×</button>
      </div>
    `;
    list.appendChild(el);
  }
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function showToast(msg) {
  const t = document.createElement("div");
  t.textContent = msg;
  t.style.cssText = "position:fixed;top:110px;left:50%;transform:translateX(-50%);background:#18181b;color:#fff;padding:8px 14px;border-radius:8px;font-size:12px;z-index:200;opacity:0;transition:opacity .2s;";
  document.body.appendChild(t);
  requestAnimationFrame(() => (t.style.opacity = 1));
  setTimeout(() => {
    t.style.opacity = 0;
    setTimeout(() => t.remove(), 200);
  }, 2000);
}
