import { markdown } from "./markdown.js";

const ogApi = window.ogApi;
const $ = (id) => document.getElementById(id);

const panels = {
  agent: $("agent-view"),
  files: $("tab-files"),
  changes: $("tab-changes"),
  terminal: $("tab-terminal"),
  browser: $("tab-browser"),
};
const tabs = document.querySelectorAll(".tab[data-tab]");

let activeTab = "agent";
let monaco = null;
let editor = null;
let openFiles = []; // [{path, label}]
let currentFilePath = null;
let terminalId = null;
let terminalHistory = [];
let terminalHistIdx = -1;

export function initTabs() {
  tabs.forEach((t) => {
    t.addEventListener("click", () => {
      const name = t.dataset.tab;
      if (name === activeTab) return;
      switchTab(name);
    });
  });

  // Files
  $("files-refresh").addEventListener("click", () => loadFilesTree());
  $("files-filter").addEventListener("input", (e) => renderFilesTree(e.target.value));
  $("files-tabs-bar").addEventListener("click", (e) => {
    const close = e.target.closest(".filetab-close");
    if (close) { closeFile(close.dataset.path); return; }
    const tab = e.target.closest(".filetab");
    if (tab) openFileInEditor(tab.dataset.path);
  });

  // Changes
  $("changes-refresh").addEventListener("click", () => loadChanges());
  $("diff-revert").addEventListener("click", () => {
    const file = $("diff-file").textContent;
    if (!file) return;
    if (!confirm("¿Revertir " + file + "?")) return;
    ogApi.ipcSend || (() => {})();
  });

  // Terminal
  $("terminal-clear").addEventListener("click", () => {
    $("terminal-output").innerHTML = "";
  });
  $("terminal-ctrlc").addEventListener("click", () => {
    if (terminalId) ogApi.chat ? null : null;
    // send Ctrl+C
    if (terminalId) sendTerminalRaw("\x03");
  });
  const termInput = $("terminal-input");
  termInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const val = termInput.value;
      termInput.value = "";
      appendTerminalLine("> " + val, "user");
      sendTerminalRaw(val + "\n");
      terminalHistory.push(val);
      terminalHistIdx = terminalHistory.length;
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (terminalHistIdx > 0) terminalHistIdx--;
      termInput.value = terminalHistory[terminalHistIdx] || "";
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (terminalHistIdx < terminalHistory.length - 1) terminalHistIdx++;
      termInput.value = terminalHistory[terminalHistIdx] || "";
    }
  });

  // Browser
  $("browser-back").addEventListener("click", () => { const wv = $("browser-webview"); if (wv.canGoBack) wv.goBack(); });
  $("browser-forward").addEventListener("click", () => { const wv = $("browser-webview"); if (wv.canGoForward) wv.goForward(); });
  $("browser-reload").addEventListener("click", () => { const wv = $("browser-webview"); wv.reload(); });
  $("browser-url").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const wv = $("browser-webview"); wv.src = $("browser-url").value; }
  });
  document.querySelectorAll("#browser-quick button").forEach((b) => {
    b.addEventListener("click", () => {
      const u = b.dataset.url;
      $("browser-url").value = u;
      $("browser-webview").src = u;
    });
  });
}

async function switchTab(name) {
  // deactivate current
  document.querySelector(`.tab[data-tab="${activeTab}"]`)?.classList.remove("active");
  panels[activeTab]?.classList.add("tab-hidden");
  activeTab = name;
  document.querySelector(`.tab[data-tab="${name}"]`)?.classList.add("active");
  panels[name]?.classList.remove("tab-hidden");

  if (name === "files") { loadFilesTree(); ensureMonaco(); }
  else if (name === "changes") { loadChanges(); }
  else if (name === "terminal") { spawnTerminal(); }
  else if (name === "browser") { /* webview already there */ }
  else if (name === "agent") { /* nothing */ }
}

// ---------- Monaco ----------
async function ensureMonaco() {
  if (monaco) return;
  await loadMonaco();
  const container = $("monaco-container");
  container.innerHTML = '<div id="monaco-editor"></div>';
  monaco.editor.defineTheme("vortex", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: { "editor.background": "#FFFFFF", "editor.foreground": "#18181B" },
  });
  editor = monaco.editor.create(document.getElementById("monaco-editor"), {
    language: "javascript",
    theme: processPreferredTheme(),
    fontSize: 13,
    lineHeight: 1.6,
    minimap: { enabled: false },
    wordWrap: "on",
    automaticLayout: true,
    readOnly: false,
  });
  editor.onDidChangeModelContent(() => {
    if (!currentFilePath) return;
    const idx = openFiles.findIndex((f) => f.path === currentFilePath);
    if (idx >= 0) openFiles[idx].dirty = true;
    renderFileTabs();
  });
  if (openFiles.length) openFileInEditor(openFiles[0].path);
}

async function loadMonaco() {
  const baseUrl = await ogApi.asset.getMonacoBaseUrl();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = baseUrl + "loader.js";
    script.onload = () => {
      window.MonacoEnvironment = {
        getBaseUrl: () => baseUrl,
      };
      require(["vs/editor/editor.main"], (m) => {
        monaco = m;
        resolve();
      }, (err) => reject(err));
    };
    script.onerror = () => reject(new Error("No se pudo cargar monaco-editor loader"));
    document.head.appendChild(script);
  });
}

function processPreferredTheme() {
  return document.documentElement.classList.contains("dark") ? "vs-dark" : "vs";
}

// ---------- Files ----------
async function loadFilesTree() {
  const res = await ogApi.session ? null : null;
  const r = await (ogApi.ipcInvoke ? ogApi.ipcInvoke("files:tree", { workspace: null }) : fetchTree(null));
  renderFilesTree("", r && r.tree ? r.tree : (r ? r.tree : []));
}

async function fetchTree(workspace) {
  // fallback via ogApi.files? not exposed; use invoke through preload is not there.
  // We expose via ogApi.files below in preload? No. Use direct invoke hack via ipcRenderer not available.
  return { tree: [] };
}

// We will expose files IPC through ogApi in preload. For now add here:
async function ipcFilesTree(workspace) {
  return ogApi.invoke ? ogApi.invoke("files:tree", { workspace }) : { tree: [] };
}

async function renderFilesTree(filter, tree) {
  const container = $("files-tree");
  container.innerHTML = "";
  const empty = $("files-empty");
  if (!tree || !tree.length) { empty.style.display = "block"; return; }
  empty.style.display = "none";
  const f = filter.toLowerCase();
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      if (f && !n.name.toLowerCase().includes(f)) continue;
      const div = document.createElement("div");
      div.className = "filetree-node";
      div.style.paddingLeft = (depth * 16 + 10) + "px";
      div.innerHTML = (n.type === "dir" ? "📁" : "📄") + " <span>" + escapeHtml(n.name) + "</span>";
      div.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (n.type === "dir") {
          div.classList.toggle("open");
          renderChildren(div, n.children, depth + 1);
        } else {
          openFileInEditor(n.path);
        }
      });
      container.appendChild(div);
      if (n.type === "dir" && div.classList.contains("open")) {
        renderChildren(div, n.children, depth + 1);
      }
    }
  };
  walk(tree, 0);
}

function renderChildren(parent, children, depth) {
  let existing = parent.querySelector(".filetree-children");
  if (!existing) {
    existing = document.createElement("div");
    existing.className = "filetree-children";
    parent.appendChild(existing);
  } else {
    existing.innerHTML = "";
  }
  const f = $("files-filter").value.toLowerCase();
  const walk = (nodes) => {
    for (const n of nodes) {
      if (f && !n.name.toLowerCase().includes(f)) continue;
      const div = document.createElement("div");
      div.className = "filetree-node";
      div.style.paddingLeft = (depth * 16 + 10) + "px";
      div.innerHTML = (n.type === "dir" ? "📁" : "📄") + " <span>" + escapeHtml(n.name) + "</span>";
      div.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (n.type === "dir") {
          div.classList.toggle("open");
          renderChildren(div, n.children, depth + 1);
        } else {
          openFileInEditor(n.path);
        }
      });
      existing.appendChild(div);
      if (n.type === "dir" && div.classList.contains("open")) {
        const sub = document.createElement("div");
        sub.className = "filetree-children";
        div.appendChild(sub);
        renderChildrenRaw(sub, n.children, depth + 1);
      }
    }
  };
  walk(children);
}
function renderChildrenRaw(parent, children, depth) {
  const f = $("files-filter").value.toLowerCase();
  for (const n of children) {
    if (f && !n.name.toLowerCase().includes(f)) continue;
    const div = document.createElement("div");
    div.className = "filetree-node";
    div.style.paddingLeft = (depth * 16 + 10) + "px";
    div.innerHTML = (n.type === "dir" ? "📁" : "📄") + " <span>" + escapeHtml(n.name) + "</span>";
    div.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (n.type === "dir") {
        div.classList.toggle("open");
        renderChildren(div, n.children, depth + 1);
      } else {
        openFileInEditor(n.path);
      }
    });
    parent.appendChild(div);
    if (n.type === "dir" && div.classList.contains("open")) {
      const sub = document.createElement("div");
      sub.className = "filetree-children";
      div.appendChild(sub);
      renderChildrenRaw(sub, n.children, depth + 1);
    }
  }
}

async function openFileInEditor(filePath) {
  await ensureMonaco();
  if (openFiles.find((f) => f.path === filePath)) { setActiveFileTab(filePath); readFile(filePath); return; }
  openFiles.push({ path: filePath, dirty: false });
  renderFileTabs();
  setActiveFileTab(filePath);
  readFile(filePath);
}

function closeFile(filePath) {
  openFiles = openFiles.filter((f) => f.path !== filePath);
  if (currentFilePath === filePath) {
    currentFilePath = null;
    $("monaco-container").innerHTML = '<div class="monaco-empty">Selecciona un archivo para editar.</div>';
    editor = null;
  }
  renderFileTabs();
}

function setActiveFileTab(filePath) {
  currentFilePath = filePath;
  renderFileTabs();
  readFile(filePath);
}

function renderFileTabs() {
  const bar = $("files-tabs-bar");
  bar.innerHTML = "";
  for (const f of openFiles) {
    const tab = document.createElement("div");
    tab.className = "filetab" + (currentFilePath === f.path ? " active" : "") + (f.dirty ? " dirty" : "");
    tab.dataset.path = f.path;
    tab.innerHTML = escapeHtml(f.path.split(/[\\/]/).pop()) + (f.dirty ? " ●" : "") +
      '<button class="filetab-close" data-path="' + escapeHtml(f.path) + ">&times;</button>";
    bar.appendChild(tab);
  }
}

async function readFile(filePath) {
  const res = await (window.ogApi.files ? window.ogApi.files.read({ filePath }) : ipcInvoke("files:read", { filePath }));
  if (!res.ok) {
    $("monaco-container").innerHTML = '<div class="monaco-empty" style="color:#e84141">No se pudo leer: ' + escapeHtml(res.error) + "</div>";
    return;
  }
  if (editor) {
    const model = monaco.editor.createModel(res.content, getLang(filePath));
    editor.setModel(model);
  } else {
    $("monaco-container").innerHTML = '<div class="monaco-empty">Editor no listo.</div>';
  }
  if (!editor) return;
  editor.focus();
}

async function writeFile() {
  if (!editor || !currentFilePath) return;
  const content = editor.getValue();
  const res = await (window.ogApi.files ? window.ogApi.files.write({ filePath: currentFilePath, content }) : ipcInvoke("files:write", { filePath: currentFilePath, content }));
  if (res.ok) {
    const idx = openFiles.findIndex((f) => f.path === currentFilePath);
    if (idx >= 0) openFiles[idx].dirty = false;
    renderFileTabs();
  } else {
    alert("Error guardando: " + res.error);
  }
}

function getLang(p) {
  const ext = p.split(".").pop().toLowerCase();
  const map = { js: "javascript", ts: "typescript", tsx: "typescriptreact", jsx: "javascriptreact", json: "json", html: "html", css: "css", py: "python", md: "markdown", sh: "shell", ps1: "powershell" };
  return map[ext] || "plaintext";
}

// ---------- Changes ----------
async function loadChanges() {
  const res = await (window.ogApi.changes ? window.ogApi.changes.list() : ipcInvoke("changes:list", { workspace: null }));
  const list = $("changes-list");
  list.innerHTML = "";
  if (!res.ok || !res.files.length) {
    list.innerHTML = '<div style="padding:10px;color:var(--text-muted);font-size:12px">Sin cambios detectados.</div>';
    $("changes-diff").style.display = "none";
    return;
  }
  for (const file of res.files) {
    const div = document.createElement("div");
    div.className = "change-item";
    div.innerHTML = '<span class="change-icon">📄</span><span class="change-name">' + escapeHtml(file) + "</span>";
    div.addEventListener("click", () => showDiff(file));
    list.appendChild(div);
  }
  $("changes-diff").style.display = "none";
}

async function showDiff(file) {
  $("diff-file").textContent = file;
  $("changes-diff").style.display = "block";
  const res = await (window.ogApi.changes ? window.ogApi.changes.diff({ filePath: file }) : ipcInvoke("changes:diff", { filePath: file }));
  const content = $("diff-content");
  content.innerHTML = '<pre class="diff-pre">' + escapeHtml(res.ok ? res.diff : "Error: " + res.error) + "</pre>";
}

// ---------- Terminal ----------
async function spawnTerminal() {
  if (terminalId) return;
  const res = await (window.ogApi.terminal ? window.ogApi.terminal.spawn({ id: "main" }) : ipcInvoke("terminal:spawn", { id: "main" }));
  if (res.ok) terminalId = "main";
  pollTerminal();
}

function sendTerminalRaw(data) {
  if (!terminalId) return;
  (window.ogApi.terminal ? window.ogApi.terminal.send({ id: terminalId, data }) : ipcInvoke("terminal:send", { id: terminalId, data }));
}

async function pollTerminal() {
  if (!terminalId) return;
  const res = await (window.ogApi.terminal ? window.ogApi.terminal.read({ id: terminalId }) : ipcInvoke("terminal:read", { id: terminalId }));
  if (res.ok && res.output) {
    appendTerminalLine(res.output, "system");
  }
  setTimeout(pollTerminal, 800);
}

function appendTerminalLine(text, type) {
  const out = $("terminal-output");
  const div = document.createElement("div");
  div.className = "terminal-line " + type;
  div.textContent = text;
  out.appendChild(div);
  out.scrollTop = out.scrollHeight;
}

// ---------- helpers ----------
function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function ipcInvoke(method, payload) {
  // preload doesn't expose generic invoke; files/changes/terminal are added below in preload
  return { ok: false, error: "IPC no expuesto para " + method };
}

// Keyboard Ctrl+S to save
window.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.key === "s") {
    e.preventDefault();
    writeFile();
  }
});
