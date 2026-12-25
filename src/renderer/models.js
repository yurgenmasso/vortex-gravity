const PRESETS = {
  cerebras: { name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1", model: "qwen-3.8-27b" },
  gemini: { name: "Google AI Studio / Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-helium" },
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free" },
  mistral: { name: "Mistral", baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-latest" },
  groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b" },
  sambanova: { name: "SambaNova", baseUrl: "https://api.sambanova.ai/v1", model: "gpt-oss-120b" },
};

let ogApi = null;
let cb = null;
let currentTab = "modelos";

export async function openModelManager(api, { onChange }) {
  ogApi = api;
  cb = onChange;

  const modal = document.getElementById("model-modal");
  const backdrop = document.getElementById("mb-backdrop");
  const closeBtn = document.getElementById("mb-close");
  const doneBtn = document.getElementById("mb-done");

  const cfg = await ogApi.config.get();
  renderProfiles(cfg);

  // Pestañas del modal
  document.querySelectorAll(".modal-tab").forEach((t) => {
    t.addEventListener("click", () => {
      document.querySelectorAll(".modal-tab").forEach((x) => x.classList.remove("active"));
      document.querySelectorAll(".modal-tab-panel").forEach((x) => x.classList.remove("active"));
      t.classList.add("active");
      const panel = document.getElementById("panel-" + t.dataset.tab);
      if (panel) panel.classList.add("active");
      currentTab = t.dataset.tab;
    });
  });

  const open = () => { modal.style.display = "flex"; };
  const close = () => { modal.style.display = "none"; teardown(); };

  closeBtn.addEventListener("click", close);
  doneBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });

  open();

  function teardown() {
    document.getElementById("btn-detect")?.removeEventListener("click", onDetectClick);
    document.getElementById("btn-test")?.removeEventListener("click", onTestClick);
    document.getElementById("btn-save")?.removeEventListener("click", onSaveClick);
    document.getElementById("form-provider")?.removeEventListener("change", onProviderChange);
    document.getElementById("mb-profiles")?.removeEventListener("click", onProfileAction);
    // Temas
    ["claro", "gris", "oscuro", "verde"].forEach((th) => {
      document.getElementById("theme-" + th)?.removeEventListener("click", () => setTheme(th));
    });
  }

  // ---- Proveedor: auto-llenar URL y modelo ----
  function onProviderChange() {
    const prov = document.getElementById("form-provider").value;
    const p = PRESETS[prov];
    if (!p) return;
    document.getElementById("form-baseurl").value = p.baseUrl;
    document.getElementById("form-model").value = p.model;
  }
  document.getElementById("form-provider").addEventListener("change", onProviderChange);
  onProviderChange();

  // ---- Detectar modelos ----
  async function onDetectClick() {
    const prov = document.getElementById("form-provider").value;
    const baseUrl = document.getElementById("form-baseurl").value;
    const apiKey = document.getElementById("form-apikey").value;
    const btn = document.getElementById("btn-detect");
    const orig = btn.textContent;
    btn.textContent = "Detectando...";
    btn.disabled = true;
    try {
      const res = await ogApi.models.list({ baseUrl, apiKey });
      const status = document.getElementById("form-status");
      if (res.ok) {
        status.textContent = `Se detectaron ${res.models.length} modelo(s): ${res.models.slice(0, 5).join(", ")}`;
        status.className = "form-status ok";
      } else {
        status.textContent = "Error: " + res.error;
        status.className = "form-status err";
      }
    } catch (err) {
      const status = document.getElementById("form-status");
      status.textContent = "Error detectando modelos";
      status.className = "form-status err";
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  }
  document.getElementById("btn-detect").addEventListener("click", onDetectClick);

  // ---- Probar conexión ----
  async function onTestClick() {
    const prov = document.getElementById("form-provider").value;
    const baseUrl = document.getElementById("form-baseurl").value;
    const apiKey = document.getElementById("form-apikey").value;
    const btn = document.getElementById("btn-test");
    const orig = btn.textContent;
    btn.textContent = "Probando...";
    btn.disabled = true;
    try {
      const res = await ogApi.models.test({ baseUrl, apiKey });
      const status = document.getElementById("form-status");
      if (res.ok) {
        status.textContent = `Conexión OK con ${prov} (${res.ms || 0} ms)`;
        status.className = "form-status ok";
      } else {
        status.textContent = `Error: ${res.error}`;
        status.className = "form-status err";
      }
    } catch (err) {
      const status = document.getElementById("form-status");
      status.textContent = "Error probando conexión";
      status.className = "form-status err";
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  }
  document.getElementById("btn-test").addEventListener("click", onTestClick);

  // ---- Guardar perfil ----
  async function onSaveClick() {
    const prov = document.getElementById("form-provider").value;
    const name = document.getElementById("form-model").value || prov;
    const baseUrl = document.getElementById("form-baseurl").value;
    const apiKey = document.getElementById("form-apikey").value;

    const cfg = await ogApi.config.get();
    const model = {
      id: `${prov}-${Date.now()}`,
      name,
      provider: prov,
      baseUrl,
      apiKey: apiKey || "",
      models: [],
      activeModel: null,
    };
    cfg.models.push(model);
    await ogApi.config.set(cfg);
    renderProfiles(cfg);
    if (cb) cb(cfg);
    const status = document.getElementById("form-status");
    status.textContent = "Perfil guardado (llave cifrada localmente)";
    status.className = "form-status ok";
  }
  document.getElementById("btn-save").addEventListener("click", onSaveClick);

  // ---- Perfiles: Activar / Editar / Eliminar ----
  async function onProfileAction(e) {
    const row = e.target.closest(".profile-item");
    if (!row) return;
    const id = row.dataset.id;
    const cfg = await ogApi.config.get();
    const model = cfg.models.find((m) => m.id === id);
    if (!model) return;

    if (e.target.classList.contains("act-active")) {
      cfg.activeModelId = id;
      await ogApi.config.set(cfg);
      renderProfiles(cfg);
      if (cb) cb(cfg);
    } else if (e.target.classList.contains("act-del")) {
      if (!confirm("¿Eliminar este perfil?")) return;
      cfg.models = cfg.models.filter((m) => m.id !== id);
      if (cfg.activeModelId === id) cfg.activeModelId = null;
      await ogApi.config.set(cfg);
      renderProfiles(cfg);
      if (cb) cb(cfg);
    }
  }
  document.getElementById("mb-profiles").addEventListener("click", onProfileAction);

  // ---- Temas (4) ----
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    // Actualizar config
    (async () => {
      const cfg = await ogApi.config.get();
      cfg.theme = theme;
      await ogApi.config.set(cfg);
      if (cb) cb(cfg);
    })();
    // Marcar visual
    ["claro", "gris", "oscuro", "verde"].forEach((th) => {
      const btn = document.getElementById("theme-" + th);
      if (th === theme) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });
  }
  ["claro", "gris", "oscuro", "verde"].forEach((th) => {
    document.getElementById("theme-" + th).addEventListener("click", () => setTheme(th));
  });

  // Marcar tema activo actual
  const activeTheme = cfg.theme || "claro";
  const activeBtn = document.getElementById("theme-" + activeTheme);
  if (activeBtn) activeBtn.classList.add("active");
}

function renderProfiles(cfg) {
  const list = document.getElementById("mb-profiles");
  list.innerHTML = "";
  const models = cfg.models || [];
  if (!models.length) {
    list.innerHTML = '<div style="padding:10px 14px;color:var(--text-muted);font-size:12px">No hay perfiles guardados.</div>';
    return;
  }
  for (const m of models) {
    const el = document.createElement("div");
    el.className = "profile-item";
    el.dataset.id = m.id;
    const active = cfg.activeModelId === m.id;
    const hasKey = (m.hasApiKey || m.configured) ? " <span style=\"color:var(--sb-accent);font-size:11px\">[clave cifrada]</span>" : "";
    el.innerHTML = `
      <div style="flex:1; min-width:0;">
        <div class="p-name">${escapeHtml(m.name)}${active ? ' <span style="color:var(--sb-accent);font-size:11px">(activo)</span>' : ""}${hasKey}</div>
        <div class="p-url">${escapeHtml(m.provider)} · ${escapeHtml(m.baseUrl || "—")}</div>
      </div>
      <div class="p-actions">
        <button class="iconbtn-sm act-active" title="${active ? "Desactivar" : "Activar"}">${active ? "✓" : "⚡"}</button>
        <button class="iconbtn-sm act-del danger" title="Eliminar">×</button>
      </div>
    `;
    list.appendChild(el);
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
