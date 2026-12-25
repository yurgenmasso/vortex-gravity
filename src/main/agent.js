/* ============================================================
   VORTEX Gravity — Núcleo Agéntico (ReAct + Dual Tool Calling)
   Modos: architect (solo lectura), code, debug (+ ask)
   Blindaje CWE-22 (realpath + bloqueo de secretos .env/.pem/.key)
   ============================================================ */

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const MAX_ITERATIONS = 15;
const MAX_TOOL_OUTPUT_CHARS = 8000;
const MAX_READ_FILE_CHARS = 12000;
const MAX_READ_FILE_LINES = 250;
const MAX_LIST_ENTRIES = 300;
const MAX_SEARCH_MATCHES = 50;
const MAX_CONTEXT_CHARS = 36000;
const MAX_MALFORMED_JSON_RETRIES = 2;
const COMMAND_TIMEOUT_MS = 60_000;

const IGNORED_DIRS = new Set([".git", ".firebase", "node_modules", ".venv", "dist", "build"]);

const READ_ONLY_TOOLS = Object.freeze([
  "list_files",
  "read_file",
  "search_in_files",
  "attempt_completion",
]);

const AGENT_MODES = Object.freeze({
  architect: Object.freeze({
    key: "architect",
    label: "Architect",
    subtitle: "Solo lectura · Plan técnico estructurado antes de editar",
    maxSteps: MAX_ITERATIONS,
    allowedTools: Object.freeze(["list_files", "read_file", "search_in_files", "attempt_completion"]),
    systemPrompt: `Eres un arquitecto de software en VORTEX Gravity (modo Architect, SOLO LECTURA).
Inspecciona el workspace usando exclusivamente herramientas de solo lectura y entrega un plan técnico estructurado y verificable antes de tocar código.

Herramientas disponibles:
- list_files(path, max_depth): lista archivos ignorando .git, node_modules, .venv, dist, build.
- read_file(path, start_line, end_line): lee rangos de un archivo.
- search_in_files(query, path): búsqueda literal segura en archivos.
- attempt_completion(summary): finaliza entregando el plan técnico estructurado.

Si tu proveedor no soporta tool calling nativo, emite exactamente:
<tool_call>{"name": "list_files", "arguments": {"path": ".", "max_depth": 2}}</tool_call>
Cuando termines, llama a attempt_completion(summary).`,
  }),
  code: Object.freeze({
    key: "code",
    label: "Code",
    subtitle: "Lectura, edición controlada y ejecución con compuerta",
    maxSteps: MAX_ITERATIONS,
    allowedTools: Object.freeze([
      "list_files",
      "read_file",
      "search_in_files",
      "write_file",
      "edit_file_block",
      "run_command",
      "attempt_completion",
    ]),
    systemPrompt: `Eres un ingeniero de software agéntico en VORTEX Gravity (modo Code).
Inspecciona primero el código real antes de editar. Prefiere edit_file_block para parches precisos y verificados; usa write_file para archivos nuevos o reescrituras completas.

Herramientas disponibles:
- list_files(path, max_depth)
- read_file(path, start_line, end_line)
- search_in_files(query, path)
- write_file(path, content)
- edit_file_block(path, target_block, replacement_block)
- run_command(command)
- attempt_completion(summary)

Si tu proveedor no soporta tool calling nativo, emite exactamente:
<tool_call>{"name": "read_file", "arguments": {"path": "package.json"}}</tool_call>
Cuando completes la tarea y verifiques los cambios, llama a attempt_completion(summary).`,
  }),
  debug: Object.freeze({
    key: "debug",
    label: "Debug",
    subtitle: "Inspección, tests/linters, stacktraces y parcheo dirigido",
    maxSteps: MAX_ITERATIONS,
    allowedTools: Object.freeze([
      "list_files",
      "read_file",
      "search_in_files",
      "write_file",
      "edit_file_block",
      "run_command",
      "attempt_completion",
    ]),
    systemPrompt: `Eres un agente especialista en depuración en VORTEX Gravity (modo Debug).
Reproduce el fallo, inspecciona stacktraces/tests/linters, localiza la causa raíz y aplica correcciones mínimas dirigidas con edit_file_block.

Herramientas disponibles:
- list_files(path, max_depth)
- read_file(path, start_line, end_line)
- search_in_files(query, path)
- write_file(path, content)
- edit_file_block(path, target_block, replacement_block)
- run_command(command)
- attempt_completion(summary)

Si tu proveedor no soporta tool calling nativo, emite exactamente:
<tool_call>{"name": "search_in_files", "arguments": {"query": "Error", "path": "."}}</tool_call>
Cuando verifiques la corrección, llama a attempt_completion(summary).`,
  }),
});

const TOOL_SCHEMAS = Object.freeze({
  list_files: {
    type: "function",
    function: {
      name: "list_files",
      description: "Lista archivos y carpetas dentro del workspace ignorando .git, node_modules, .venv, dist y build.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa dentro del workspace ('.' para raíz)." },
          max_depth: { type: "integer", description: "Profundidad máxima (1 a 6, defecto 3)." },
        },
        required: [],
      },
    },
  },
  read_file: {
    type: "function",
    function: {
      name: "read_file",
      description: "Lee el contenido de un archivo del workspace con rango opcional de líneas.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa del archivo." },
          start_line: { type: "integer", description: "Línea inicial (1-based, opcional)." },
          end_line: { type: "integer", description: "Línea final inclusiva (1-based, opcional)." },
        },
        required: ["path"],
      },
    },
  },
  search_in_files: {
    type: "function",
    function: {
      name: "search_in_files",
      description: "Búsqueda literal segura de texto dentro de archivos del workspace.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Texto literal a buscar." },
          path: { type: "string", description: "Subcarpeta o archivo relativo donde buscar ('.' por defecto)." },
        },
        required: ["query"],
      },
    },
  },
  write_file: {
    type: "function",
    function: {
      name: "write_file",
      description: "Crea o sobrescribe un archivo dentro del workspace guardando respaldo undo.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa del archivo." },
          content: { type: "string", description: "Contenido completo a escribir." },
        },
        required: ["path", "content"],
      },
    },
  },
  edit_file_block: {
    type: "function",
    function: {
      name: "edit_file_block",
      description: "Reemplaza exactamente un bloque único de texto en un archivo. Falla si target_block no existe o es ambiguo.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa del archivo." },
          target_block: { type: "string", description: "Bloque exacto y único a reemplazar." },
          replacement_block: { type: "string", description: "Bloque nuevo de reemplazo." },
        },
        required: ["path", "target_block", "replacement_block"],
      },
    },
  },
  run_command: {
    type: "function",
    function: {
      name: "run_command",
      description: "Ejecuta un comando en el workspace (timeout 60s). Comandos fuera de la lista blanca de solo lectura requieren aprobación del usuario.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Comando a ejecutar." },
        },
        required: ["command"],
      },
    },
  },
  attempt_completion: {
    type: "function",
    function: {
      name: "attempt_completion",
      description: "Finaliza el ciclo agéntico entregando un resumen verificable al usuario.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string", description: "Resumen final verificable de hallazgos o cambios." },
        },
        required: ["summary"],
      },
    },
  },
});

const TOOLS = Object.freeze(Object.values(TOOL_SCHEMAS));

function getModeConfig(key) {
  if (typeof key !== "string") return null;
  const k = key.toLowerCase().trim();
  return AGENT_MODES[k] || null;
}

function getToolsForMode(modeKey) {
  const mode = getModeConfig(modeKey);
  if (!mode) return [];
  return mode.allowedTools.map((name) => TOOL_SCHEMAS[name]).filter(Boolean);
}

function isToolAllowed(modeKey, toolName) {
  const mode = getModeConfig(modeKey);
  if (!mode) return false;
  return mode.allowedTools.includes(toolName);
}

function isReadOnlyTool(name) {
  return READ_ONLY_TOOLS.includes(name);
}

function systemPromptForMode(modeKey, opts = {}) {
  const mode = getModeConfig(modeKey) || AGENT_MODES.code;
  const ws = typeof opts.workspacePath === "string" ? opts.workspacePath.trim() : "";
  const extra = [];
  if (ws) {
    extra.push("");
    extra.push(`WORKSPACE ACTIVO: ${ws}`);
    extra.push(`Herramientas habilitadas: ${mode.allowedTools.join(", ")}.`);
    extra.push(`Límite máximo de pasos: ${mode.maxSteps}.`);
  } else {
    extra.push("");
    extra.push("No hay workspace abierto. Indica al usuario que agregue o seleccione una carpeta de proyecto antes de operar sobre archivos.");
  }
  return mode.systemPrompt + "\n" + extra.join("\n");
}

// ---------------------------------------------------------------------------
// Blindaje CWE-22: Validación de rutas, symlinks y bloqueo de archivos sensibles
// ---------------------------------------------------------------------------

function isSensitiveFilePath(targetPath) {
  const normalized = String(targetPath || "").replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (lower === ".env" || lower.startsWith(".env.")) return true;
    if (lower.endsWith(".pem") || lower.endsWith(".key")) return true;
    if (lower === "id_rsa" || lower.startsWith("id_rsa.")) return true;
    if (lower === "id_ed25519" || lower.startsWith("id_ed25519.")) return true;
  }
  return false;
}

function isWithinRoot(rootPath, candidatePath) {
  const normRoot = process.platform === "win32" ? rootPath.toLowerCase() : rootPath;
  const normCand = process.platform === "win32" ? candidatePath.toLowerCase() : candidatePath;
  if (normCand === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normCand.startsWith(prefix);
}

function resolveNearestExistingRealpath(absPath) {
  let cursor = absPath;
  const maxWalk = 64;
  for (let i = 0; i < maxWalk; i++) {
    if (fs.existsSync(cursor)) {
      return fs.realpathSync(cursor);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

/**
 * Valida estrictamente que targetPath permanezca dentro de workspaceRoot
 * usando path.resolve + fs.realpathSync y bloqueando archivos sensibles.
 */
function resolveWorkspacePath(workspaceRoot, targetPath, opts = {}) {
  if (typeof workspaceRoot !== "string" || !workspaceRoot.trim()) {
    return {
      ok: false,
      resolved: null,
      error: "No hay carpeta de proyecto asignada a esta conversación. Indica al usuario que abra el chat dentro de un proyecto en el sidebar.",
    };
  }
  if (typeof targetPath !== "string" || targetPath.includes("\0")) {
    return { ok: false, resolved: null, error: "Ruta inválida (carácter nulo o tipo incorrecto)" };
  }
  const trimmedTarget = targetPath.trim() || ".";
  if (trimmedTarget.startsWith("\\\\") || trimmedTarget.startsWith("//")) {
    return { ok: false, resolved: null, error: "Ruta UNC/red bloqueada (path traversal)" };
  }

  let wsReal;
  let wsExists = false;
  try {
    const wsAbs = path.resolve(workspaceRoot);
    wsExists = fs.existsSync(wsAbs);
    wsReal = wsExists ? fs.realpathSync(wsAbs) : wsAbs;
  } catch (e) {
    return { ok: false, resolved: null, error: `Workspace inválido: ${e.message}` };
  }

  const candidateAbs = path.resolve(wsReal, trimmedTarget);
  if (!isWithinRoot(wsReal, candidateAbs)) {
    return { ok: false, resolved: null, error: "Ruta fuera del workspace (path traversal bloqueado)" };
  }

  // Verificar symlinks reales en disco (o padre real si es archivo nuevo dentro de un workspace existente)
  try {
    if (fs.existsSync(candidateAbs)) {
      const realTarget = fs.realpathSync(candidateAbs);
      if (!isWithinRoot(wsReal, realTarget)) {
        return { ok: false, resolved: null, error: "Enlace simbólico fuera del workspace bloqueado" };
      }
      if (!opts.allowSensitive && (isSensitiveFilePath(trimmedTarget) || isSensitiveFilePath(realTarget))) {
        return { ok: false, resolved: null, error: `Acceso bloqueado a archivo sensible: ${path.basename(realTarget)}` };
      }
      return { ok: true, resolved: realTarget, workspaceReal: wsReal };
    } else {
      if (wsExists) {
        const parentReal = resolveNearestExistingRealpath(path.dirname(candidateAbs));
        if (parentReal && !isWithinRoot(wsReal, parentReal)) {
          return { ok: false, resolved: null, error: "Directorio padre apunta fuera del workspace (symlink bloqueado)" };
        }
      }
      if (!opts.allowSensitive && (isSensitiveFilePath(trimmedTarget) || isSensitiveFilePath(candidateAbs))) {
        return { ok: false, resolved: null, error: `Acceso bloqueado a archivo sensible: ${path.basename(candidateAbs)}` };
      }
      return { ok: true, resolved: candidateAbs, workspaceReal: wsReal };
    }
  } catch (e) {
    return { ok: false, resolved: null, error: `Error validando ruta: ${e.message}` };
  }
}

// Alias retrocompatible
function resolveSafe(workspace, target) {
  return resolveWorkspacePath(workspace, target);
}

// ---------------------------------------------------------------------------
// Lista blanca estricta de comandos de solo lectura (sin metacaracteres shell)
// ---------------------------------------------------------------------------

const SHELL_METACHARS_RE = /[;&|`$<>()\r\n]/;

const SAFE_READONLY_COMMAND_PATTERNS = [
  /^git\s+status(\s+--short|\s+-s|\s+-sb)?$/i,
  /^git\s+diff(\s+--stat|\s+--cached|\s+--staged)?$/i,
  /^git\s+log(\s+-n\s+\d+|\s+--oneline|\s+-\d+)*$/i,
  /^git\s+branch(\s+-a|\s+--show-current)?$/i,
  /^npm\s+test$/i,
  /^npm\s+run\s+(test|lint|build|check|typecheck)$/i,
  /^pytest(\s+-q|\s+-v|\s+--maxfail=\d+)*$/i,
  /^node\s+--test(\s+[A-Za-z0-9_./\\*-]+)*$/i,
];

function isSafeReadOnlyCommand(command) {
  if (typeof command !== "string") return false;
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (SHELL_METACHARS_RE.test(trimmed)) return false;
  return SAFE_READONLY_COMMAND_PATTERNS.some((re) => re.test(trimmed));
}

function requiresUserApproval(toolName, args = {}, autoApprove = false, modeKey = "code") {
  if (isReadOnlyTool(toolName)) return false;
  if (toolName === "run_command") {
    return !isSafeReadOnlyCommand(args && args.command);
  }
  if (toolName === "write_file" || toolName === "edit_file_block") {
    if (String(modeKey || "").toLowerCase() === "code") {
      return true;
    }
    return !autoApprove;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Generador de Diff unificado y pila Undo en memoria
// ---------------------------------------------------------------------------

const undoSnapshots = []; // { path, existed, previousContent, timestamp }
const MAX_UNDO_SNAPSHOTS = 50;

function pushUndoSnapshot(filePath, existed, previousContent) {
  undoSnapshots.push({
    path: filePath,
    existed,
    previousContent: existed ? previousContent : null,
    timestamp: Date.now(),
  });
  if (undoSnapshots.length > MAX_UNDO_SNAPSHOTS) {
    undoSnapshots.shift();
  }
}

function generateUnifiedDiff(relPath, beforeText, afterText, maxLines = 120) {
  const beforeLines = beforeText == null ? [] : String(beforeText).split("\n");
  const afterLines = afterText == null ? [] : String(afterText).split("\n");
  const out = [`--- a/${relPath}`, `+++ b/${relPath}`];

  let start = 0;
  while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start]) {
    start++;
  }
  let endBefore = beforeLines.length - 1;
  let endAfter = afterLines.length - 1;
  while (endBefore >= start && endAfter >= start && beforeLines[endBefore] === afterLines[endAfter]) {
    endBefore--;
    endAfter--;
  }

  const ctxStart = Math.max(0, start - 2);
  const ctxEndBefore = Math.min(beforeLines.length - 1, endBefore + 2);
  const ctxEndAfter = Math.min(afterLines.length - 1, endAfter + 2);

  out.push(`@@ -${ctxStart + 1},${Math.max(0, ctxEndBefore - ctxStart + 1)} +${ctxStart + 1},${Math.max(0, ctxEndAfter - ctxStart + 1)} @@`);
  for (let i = ctxStart; i < start; i++) out.push(` ${beforeLines[i]}`);
  for (let i = start; i <= endBefore; i++) out.push(`-${beforeLines[i]}`);
  for (let i = start; i <= endAfter; i++) out.push(`+${afterLines[i]}`);
  for (let i = endAfter + 1; i <= ctxEndAfter; i++) out.push(` ${afterLines[i]}`);

  if (out.length > maxLines) {
    return out.slice(0, maxLines).join("\n") + `\n... (diff truncado, ${out.length - maxLines} líneas omitidas)`;
  }
  return out.join("\n");
}

function previewToolAction(name, args, workspace) {
  if (name === "write_file") {
    const safety = resolveWorkspacePath(workspace, args && args.path, { allowNonExistent: true });
    if (!safety.ok) return { diff: "", error: safety.error };
    const existed = fs.existsSync(safety.resolved);
    const prev = existed ? fs.readFileSync(safety.resolved, "utf8") : "";
    const rel = path.relative(safety.workspaceReal, safety.resolved).replace(/\\/g, "/");
    return { diff: generateUnifiedDiff(rel, prev, String((args && args.content) || "")) };
  }
  if (name === "edit_file_block") {
    const safety = resolveWorkspacePath(workspace, args && args.path);
    if (!safety.ok) return { diff: "", error: safety.error };
    if (!fs.existsSync(safety.resolved)) return { diff: "", error: "Archivo no encontrado" };
    const prev = fs.readFileSync(safety.resolved, "utf8");
    const target = String((args && args.target_block) || "");
    const replacement = String((args && args.replacement_block) || "");
    if (!target || !prev.includes(target)) return { diff: "", error: "target_block no encontrado" };
    const next = prev.replace(target, replacement);
    const rel = path.relative(safety.workspaceReal, safety.resolved).replace(/\\/g, "/");
    return { diff: generateUnifiedDiff(rel, prev, next) };
  }
  return { diff: "" };
}

// ---------------------------------------------------------------------------
// Implementación de herramientas de Workspace
// ---------------------------------------------------------------------------

function listFilesSafe(resolvedDir, workspaceReal, maxDepth = 3) {
  const depthLimit = Math.min(Math.max(parseInt(maxDepth, 10) || 3, 1), 6);
  const entries = [];
  let truncated = false;

  function walk(dir, depth) {
    if (entries.length >= MAX_LIST_ENTRIES) {
      truncated = true;
      return;
    }
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    items.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
    for (const item of items) {
      if (entries.length >= MAX_LIST_ENTRIES) {
        truncated = true;
        return;
      }
      if (IGNORED_DIRS.has(item.name)) continue;
      if (isSensitiveFilePath(item.name)) continue;
      const full = path.join(dir, item.name);
      const rel = path.relative(workspaceReal, full).replace(/\\/g, "/");
      if (isSensitiveFilePath(rel)) continue;
      const isDir = item.isDirectory();
      entries.push({ path: rel, name: item.name, type: isDir ? "dir" : "file" });
      if (isDir && depth < depthLimit) {
        walk(full, depth + 1);
      }
    }
  }

  try {
    const stat = fs.statSync(resolvedDir);
    if (!stat.isDirectory()) return { ok: false, error: "La ruta no es un directorio" };
    walk(resolvedDir, 1);
    return { ok: true, entries, truncated, total: entries.length };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function readFileSafe(resolved, startLine, endLine) {
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { ok: false, error: "No es un archivo" };
    const raw = fs.readFileSync(resolved, "utf8");
    const allLines = raw.split(/\r?\n/);
    const totalLines = allLines.length;
    const s = Math.max(1, parseInt(startLine, 10) || 1);
    const requestedEnd = parseInt(endLine, 10) || Math.min(totalLines, s + MAX_READ_FILE_LINES - 1);
    const e = Math.min(totalLines, Math.max(s, requestedEnd), s + MAX_READ_FILE_LINES - 1);

    let slice = allLines.slice(s - 1, e).map((line, i) => `${s + i}: ${line}`).join("\n");
    let truncated = e < totalLines;
    if (slice.length > MAX_READ_FILE_CHARS) {
      slice = slice.slice(0, MAX_READ_FILE_CHARS) + "\n... [Archivo truncado por límite de contexto]";
      truncated = true;
    }
    return {
      ok: true,
      content: slice,
      start_line: s,
      end_line: e,
      total_lines: totalLines,
      truncated,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function searchInFilesSafe(resolvedRoot, workspaceReal, query) {
  const needle = String(query || "");
  if (!needle) return { ok: false, error: "El parámetro query no puede estar vacío" };
  const matches = [];
  let truncated = false;

  function searchFile(filePath) {
    if (matches.length >= MAX_SEARCH_MATCHES) {
      truncated = true;
      return;
    }
    const rel = path.relative(workspaceReal, filePath).replace(/\\/g, "/");
    if (isSensitiveFilePath(rel)) return;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > 512 * 1024) return;
      const content = fs.readFileSync(filePath, "utf8");
      if (content.includes("\0")) return; // Omitir binarios
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(needle)) {
          matches.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 240) });
          if (matches.length >= MAX_SEARCH_MATCHES) {
            truncated = true;
            return;
          }
        }
      }
    } catch (_) {}
  }

  function walk(dir) {
    if (matches.length >= MAX_SEARCH_MATCHES) return;
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (_) { return; }
    for (const item of items) {
      if (matches.length >= MAX_SEARCH_MATCHES) return;
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.isFile()) searchFile(full);
    }
  }

  try {
    const stat = fs.statSync(resolvedRoot);
    if (stat.isFile()) searchFile(resolvedRoot);
    else if (stat.isDirectory()) walk(resolvedRoot);
    return { ok: true, matches, total: matches.length, truncated };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function writeFileSafe(resolved, workspaceReal, content) {
  try {
    const existed = fs.existsSync(resolved);
    const prev = existed ? fs.readFileSync(resolved, "utf8") : "";
    const text = String(content == null ? "" : content);
    pushUndoSnapshot(resolved, existed, prev);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, text, "utf8");
    const rel = path.relative(workspaceReal, resolved).replace(/\\/g, "/");
    return {
      ok: true,
      path: rel,
      created: !existed,
      bytesWritten: Buffer.byteLength(text, "utf8"),
      diff: generateUnifiedDiff(rel, prev, text),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function editFileBlockSafe(resolved, workspaceReal, targetBlock, replacementBlock) {
  try {
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: "Archivo no encontrado" };
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { ok: false, error: "No es un archivo" };

    const target = String(targetBlock == null ? "" : targetBlock);
    const replacement = String(replacementBlock == null ? "" : replacementBlock);
    if (!target) {
      return { ok: false, error: "target_block no puede estar vacío (parches ciegos prohibidos)" };
    }

    const prev = fs.readFileSync(resolved, "utf8");
    const firstIdx = prev.indexOf(target);
    if (firstIdx === -1) {
      return { ok: false, error: "target_block no coincide exactamente con el contenido del archivo" };
    }
    const secondIdx = prev.indexOf(target, firstIdx + 1);
    if (secondIdx !== -1) {
      return { ok: false, error: "target_block es ambiguo (aparece más de una vez). Proporciona más contexto único." };
    }

    const next = prev.slice(0, firstIdx) + replacement + prev.slice(firstIdx + target.length);
    pushUndoSnapshot(resolved, true, prev);
    fs.writeFileSync(resolved, next, "utf8");
    const rel = path.relative(workspaceReal, resolved).replace(/\\/g, "/");
    return {
      ok: true,
      path: rel,
      diff: generateUnifiedDiff(rel, prev, next),
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function runCommandSafe(command, workspaceReal) {
  const cmd = String(command || "").trim();
  if (!cmd) return { ok: false, error: "Comando vacío" };
  try {
    const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs = process.platform === "win32" ? ["/c", cmd] : ["-c", cmd];
    const stdout = execFileSync(shellBin, shellArgs, {
      cwd: workspaceReal,
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
      windowsHide: true,
    });
    const outStr = String(stdout || "");
    return {
      ok: true,
      exitCode: 0,
      stdout: outStr.length > MAX_TOOL_OUTPUT_CHARS ? outStr.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n[stdout truncado]" : outStr,
      stderr: "",
    };
  } catch (e) {
    const outStr = e.stdout ? String(e.stdout) : "";
    const errStr = e.stderr ? String(e.stderr) : "";
    return {
      ok: false,
      exitCode: typeof e.status === "number" ? e.status : -1,
      error: e.killed ? `Timeout de comando (${COMMAND_TIMEOUT_MS / 1000}s)` : e.message,
      stdout: outStr.length > MAX_TOOL_OUTPUT_CHARS ? outStr.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n[stdout truncado]" : outStr,
      stderr: errStr.length > MAX_TOOL_OUTPUT_CHARS ? errStr.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n[stderr truncado]" : errStr,
    };
  }
}

function executeTool(name, rawArgs, workspace, modeKey) {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  const mode = getModeConfig(modeKey);
  if (!mode || !mode.allowedTools.includes(name)) {
    return { ok: false, error: `Herramienta "${name}" no permitida en modo "${modeKey || "desconocido"}"` };
  }

  if (name === "attempt_completion") {
    const summary = String(args.summary || "").trim();
    if (!summary) return { ok: false, error: "attempt_completion requiere un summary no vacío" };
    return { ok: true, completed: true, summary };
  }

  if (name === "run_command") {
    const wsSafety = resolveWorkspacePath(workspace, ".");
    if (!wsSafety.ok) return { ok: false, error: wsSafety.error };
    return runCommandSafe(args.command, wsSafety.workspaceReal);
  }

  const targetPath = args.path !== undefined ? args.path : ".";
  const allowNonExistent = name === "write_file";
  const safety = resolveWorkspacePath(workspace, targetPath, { allowNonExistent });
  if (!safety.ok) {
    return { ok: false, error: safety.error || "Ruta fuera del workspace (path traversal bloqueado)" };
  }

  switch (name) {
    case "list_files":
      return listFilesSafe(safety.resolved, safety.workspaceReal, args.max_depth);
    case "read_file":
      return readFileSafe(safety.resolved, args.start_line, args.end_line);
    case "search_in_files":
      return searchInFilesSafe(safety.resolved, safety.workspaceReal, args.query || args.pattern || "");
    case "write_file":
      return writeFileSafe(safety.resolved, safety.workspaceReal, args.content);
    case "edit_file_block":
      return editFileBlockSafe(safety.resolved, safety.workspaceReal, args.target_block, args.replacement_block);
    default:
      return { ok: false, error: `Herramienta desconocida: ${name}` };
  }
}

// ---------------------------------------------------------------------------
// Soporte Dual de Tool Calling + Validación de Esquemas + Compactación
// ---------------------------------------------------------------------------

function validateToolCall(call, modeKey) {
  if (!call || typeof call !== "object" || typeof call.name !== "string") {
    return { ok: false, error: "Llamada de herramienta sin nombre válido" };
  }
  const schema = TOOL_SCHEMAS[call.name];
  if (!schema) {
    return { ok: false, error: `Herramienta desconocida: ${call.name}` };
  }
  if (modeKey && !isToolAllowed(modeKey, call.name)) {
    return { ok: false, error: `Herramienta "${call.name}" no permitida en modo "${modeKey}"` };
  }
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, error: `Argumentos inválidos para ${call.name}: debe ser un objeto JSON` };
  }
  const params = schema.function.parameters || {};
  const required = Array.isArray(params.required) ? params.required : [];
  for (const req of required) {
    if (args[req] === undefined || args[req] === null || (typeof args[req] === "string" && !args[req].trim() && req !== "content" && req !== "replacement_block")) {
      return { ok: false, error: `Falta argumento requerido "${req}" para ${call.name}` };
    }
  }
  const props = params.properties || {};
  for (const [k, def] of Object.entries(props)) {
    if (args[k] === undefined || args[k] === null) continue;
    if (def.type === "string" && typeof args[k] !== "string") {
      return { ok: false, error: `Argumento "${k}" en ${call.name} debe ser string` };
    }
    if (def.type === "integer" && (!Number.isFinite(Number(args[k])))) {
      return { ok: false, error: `Argumento "${k}" en ${call.name} debe ser entero` };
    }
  }
  return { ok: true, call: { name: call.name, arguments: args } };
}

function stripStreamingChunk(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, "")
    .replace(/TOOL_CALL\{[\s\S]*?\}TOOL_CALL/g, "");
}

function stripToolCallBlocks(text) {
  if (typeof text !== "string") return "";
  return stripStreamingChunk(text);
}

function concatStreamChunks(chunks) {
  const list = Array.isArray(chunks) ? chunks : [];
  let acc = "";
  for (const c of list) {
    if (typeof c === "string" && c.length > 0) {
      acc += stripStreamingChunk(c);
    }
  }
  return acc;
}

function parseDualToolCalls({ content = "", toolCalls = [] } = {}, modeKey) {
  const validCalls = [];
  const parseErrors = [];

  // 1) Tool calls nativos OpenAI
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    for (const tc of toolCalls) {
      const fn = tc && tc.function ? tc.function : tc;
      const name = fn && fn.name ? String(fn.name).trim() : "";
      let argsObj = fn && fn.arguments;
      if (typeof argsObj === "string") {
        try {
          argsObj = argsObj.trim() ? JSON.parse(argsObj) : {};
        } catch (e) {
          parseErrors.push(`JSON malformado en argumentos de "${name || "tool"}": ${e.message}`);
          continue;
        }
      }
      const check = validateToolCall({ name, arguments: argsObj }, modeKey);
      if (check.ok) validCalls.push(check.call);
      else parseErrors.push(check.error);
    }
    return { calls: validCalls, parseErrors, source: "native" };
  }

  // 2) Fallback estructurado <tool_call>{...}</tool_call>
  const text = String(content || "");
  const xmlTagRe = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
  let m;
  let foundTag = false;
  while ((m = xmlTagRe.exec(text)) !== null) {
    foundTag = true;
    try {
      const parsed = JSON.parse(m[1]);
      const argsObj = parsed.arguments !== undefined ? parsed.arguments : (parsed.args || {});
      const check = validateToolCall({ name: parsed.name, arguments: argsObj }, modeKey);
      if (check.ok) validCalls.push(check.call);
      else parseErrors.push(check.error);
    } catch (e) {
      parseErrors.push(`JSON malformado dentro de <tool_call>: ${e.message}`);
    }
  }
  if (foundTag) {
    return { calls: validCalls, parseErrors, source: "xml_fallback" };
  }

  // 3) Compatibilidad heredada TOOL_CALL{...}TOOL_CALL
  const legacyRe = /TOOL_CALL\s*([\s\S]*?)\s*TOOL_CALL/g;
  while ((m = legacyRe.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(m[1]);
      const check = validateToolCall({ name: parsed.name, arguments: parsed.arguments || {} }, modeKey);
      if (check.ok) validCalls.push(check.call);
      else parseErrors.push(check.error);
    } catch (e) {
      parseErrors.push(`JSON malformado en TOOL_CALL: ${e.message}`);
    }
  }

  return { calls: validCalls, parseErrors, source: validCalls.length ? "legacy" : "none" };
}

function sanitizeMessagesForProvider(messages) {
  const out = [];
  const list = Array.isArray(messages) ? messages : [];
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    let role = m.role;
    if (role !== "system" && role !== "user" && role !== "assistant") {
      role = "user";
    }
    let content = m.content;
    if (content == null) content = "";
    if (typeof content !== "string") {
      try {
        content = typeof content === "object" ? JSON.stringify(content) : String(content);
      } catch (_) {
        content = String(content);
      }
    }
    if (role === "user" && content.length > MAX_TOOL_OUTPUT_CHARS * 2) {
      content = content.slice(0, MAX_TOOL_OUTPUT_CHARS * 2) + "\n[Salida truncada por limite de contexto]";
    }
    if (!content.trim()) continue;
    out.push({ role, content });
  }
  return out;
}

function compactConversationHistory(messages, maxChars = MAX_CONTEXT_CHARS) {
  const list = sanitizeMessagesForProvider(messages);
  const totalChars = list.reduce((acc, m) => acc + m.content.length, 0);
  if (totalChars <= maxChars || list.length <= 6) {
    return list;
  }

  const head = [];
  let startIdx = 0;
  if (list[0] && list[0].role === "system") {
    head.push(list[0]);
    startIdx = 1;
  }
  if (list[startIdx] && list[startIdx].role === "user") {
    head.push(list[startIdx]);
    startIdx += 1;
  }

  const tailCount = Math.min(4, list.length - startIdx);
  const middle = list.slice(startIdx, list.length - tailCount);
  const tail = list.slice(list.length - tailCount);

  if (middle.length === 0) return list;

  const summaryLines = middle.map((m, idx) => {
    const snippet = m.content.replace(/\s+/g, " ").trim().slice(0, 180);
    return `[Paso ${idx + 1} · ${m.role}]: ${snippet}`;
  });
  const compactNotice = {
    role: "user",
    content: `[Historial compactado automáticamente (${middle.length} mensajes previos resumidos para respetar límites de contexto)]\n` + summaryLines.join("\n"),
  };

  return [...head, compactNotice, ...tail];
}

// ---------------------------------------------------------------------------
// Orquestador Agéntico ReAct (reutilizable en Main Process y Tests)
// ---------------------------------------------------------------------------

async function runAgentLoop({
  messages,
  mode = "code",
  workspace,
  maxIterations = MAX_ITERATIONS,
  autoApprove = false,
  signal,
  callLLM,
  requestApproval,
  onChunk,
  onToolCall,
  onToolResult,
  onMeta,
  onActivity,
}) {
  const modeKey = typeof mode === "string" ? mode.toLowerCase().trim() : "code";
  const modeCfg = getModeConfig(modeKey);
  if (!modeCfg) {
    return { ok: false, errorCode: "UNKNOWN_MODE", error: `Modo "${mode}" no reconocido. Modos válidos: architect, code, debug.` };
  }
  const limit = Math.min(Math.max(Number(maxIterations) || MAX_ITERATIONS, 1), MAX_ITERATIONS);
  const systemPrompt = systemPromptForMode(modeKey, { workspacePath: workspace });
  const tools = getToolsForMode(modeKey);
  const history = Array.isArray(messages) ? messages.map((m) => ({ ...m })) : [];

  let iteration = 0;
  let malformedAttempts = 0;
  const excludeProviders = [];
  let lastMeta = null;
  const steps = [];

  while (iteration < limit) {
    if (signal && signal.aborted) {
      return { ok: false, aborted: true, errorCode: "ABORTED", iterations: iteration, steps, meta: lastMeta };
    }
    iteration++;
    if (typeof onActivity === "function") {
      onActivity("thinking", "Thinking", `Paso ${iteration}/${limit} (${modeCfg.label})...`);
    }

    const requestMessages = compactConversationHistory([
      { role: "system", content: systemPrompt },
      ...history,
    ]);

    const llmRes = await callLLM({
      messages: requestMessages,
      tools,
      tool_choice: "auto",
      allowToolFallback: true,
      excludeProviders: excludeProviders.slice(),
      signal,
      onChunk: (chunk) => {
        if (chunk && typeof chunk.content === "string" && chunk.content.length > 0 && typeof onChunk === "function") {
          const clean = stripStreamingChunk(chunk.content);
          if (clean.length > 0) onChunk(clean);
        }
      },
    });

    if (signal && signal.aborted || llmRes.aborted) {
      return { ok: false, aborted: true, errorCode: "ABORTED", iterations: iteration, steps, meta: lastMeta };
    }

    if (!llmRes.ok) {
      return {
        ok: false,
        errorCode: llmRes.errorCode || "LLM_ERROR",
        error: llmRes.error || "Fallo del modelo",
        iterations: iteration,
        steps,
        meta: {
          providerUsed: llmRes.providerUsed || null,
          modelUsed: llmRes.modelUsed || null,
          latencyMs: llmRes.latencyMs || 0,
          tokens: llmRes.tokens || null,
          failoverTrace: llmRes.failoverTrace || [],
        },
      };
    }

    lastMeta = {
      providerUsed: llmRes.providerUsed || null,
      modelUsed: llmRes.modelUsed || null,
      latencyMs: llmRes.latencyMs || 0,
      tokens: llmRes.tokens || null,
      failoverTrace: llmRes.failoverTrace || [],
    };
    if (typeof onMeta === "function") onMeta(lastMeta);

    const parsed = parseDualToolCalls({ content: llmRes.content, toolCalls: llmRes.toolCalls }, modeKey);

    // Recuperación automática ante JSON malformado (máx 2 reintentos, luego failover)
    if (parsed.parseErrors.length > 0 && parsed.calls.length === 0) {
      malformedAttempts++;
      if (malformedAttempts <= MAX_MALFORMED_JSON_RETRIES) {
        history.push({ role: "assistant", content: llmRes.content || "[tool_call malformado]" });
        history.push({
          role: "user",
          content: `Error de formato en tu llamada a herramienta: ${parsed.parseErrors.join("; ")}. Corrige el JSON estrictamente conforme al esquema o responde sin llamar herramientas.`,
        });
        continue;
      }
      if (llmRes.providerUsed && !excludeProviders.includes(llmRes.providerUsed)) {
        excludeProviders.push(llmRes.providerUsed);
        malformedAttempts = 0;
        history.push({
          role: "user",
          content: "El proveedor anterior produjo llamadas JSON inválidas. Continúa con la tarea usando el esquema exacto de herramientas.",
        });
        continue;
      }
      return {
        ok: false,
        errorCode: "MALFORMED_TOOL_CALL",
        error: `JSON de herramienta malformado: ${parsed.parseErrors.join("; ")}`,
        iterations: iteration,
        steps,
        meta: lastMeta,
      };
    }

    malformedAttempts = 0;

    if (parsed.calls.length === 0) {
      const cleanFinal = stripToolCallBlocks(llmRes.content || "");
      if (cleanFinal) history.push({ role: "assistant", content: cleanFinal });
      return {
        ok: true,
        completed: true,
        summary: cleanFinal,
        iterations: iteration,
        steps,
        meta: lastMeta,
      };
    }

    for (const call of parsed.calls) {
      if (signal && signal.aborted) {
        return { ok: false, aborted: true, errorCode: "ABORTED", iterations: iteration, steps, meta: lastMeta };
      }

      if (call.name === "attempt_completion") {
        const res = executeTool(call.name, call.arguments, workspace, modeKey);
        steps.push({ tool: call.name, arguments: call.arguments, result: res });
        if (typeof onToolCall === "function") onToolCall(call.name, call.arguments, {});
        if (typeof onToolResult === "function") onToolResult(call.name, res);
        if (res.ok) {
          return {
            ok: true,
            completed: true,
            summary: res.summary,
            iterations: iteration,
            steps,
            meta: lastMeta,
          };
        }
      }

      const preview = previewToolAction(call.name, call.arguments, workspace);
      if (typeof onToolCall === "function") {
        onToolCall(call.name, call.arguments, preview);
      }

      const needsApproval = requiresUserApproval(call.name, call.arguments, autoApprove, modeKey);
      if (needsApproval) {
        if (typeof onActivity === "function") {
          onActivity("waiting", "Waiting approval", `Esperando aprobación para ${call.name}`);
        }
        let approved = false;
        if (typeof requestApproval === "function") {
          approved = (await requestApproval(call.name, call.arguments, preview)) === true;
        }
        if (approved !== true) {
          const denied = { ok: false, rejected: true, error: "Operación rechazada por el usuario" };
          if (typeof onToolResult === "function") onToolResult(call.name, denied);
          return {
            ok: false,
            aborted: true,
            errorCode: "USER_REJECTED",
            error: "Operación rechazada por el usuario",
            iterations: iteration,
            steps,
            meta: lastMeta,
          };
        }
      }

      if (typeof onActivity === "function") {
        onActivity("running", "Running", `${call.name}${call.arguments.path ? " · " + call.arguments.path : call.arguments.command ? " · " + call.arguments.command.slice(0, 32) : ""}`);
      }

      const toolResult = executeTool(call.name, call.arguments, workspace, modeKey);
      steps.push({ tool: call.name, arguments: call.arguments, result: toolResult });
      if (typeof onToolResult === "function") onToolResult(call.name, toolResult);

      const serialized = (() => {
        try { return JSON.stringify(toolResult); } catch (_) { return String(toolResult); }
      })();
      const truncatedResult = serialized.length > MAX_TOOL_OUTPUT_CHARS
        ? serialized.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n...[Resultado truncado]"
        : serialized;

      history.push({
        role: "assistant",
        content: `<tool_call>${JSON.stringify({ name: call.name, arguments: call.arguments })}</tool_call>`,
      });
      history.push({
        role: "user",
        content: `Resultado de herramienta (${call.name}):\n${truncatedResult}`,
      });
    }
  }

  return {
    ok: false,
    errorCode: "MAX_ITERATIONS_REACHED",
    error: `Se alcanzó el límite máximo de ${limit} iteraciones sin completar la tarea.`,
    iterations: iteration,
    steps,
    meta: lastMeta,
  };
}

module.exports = {
  TOOLS,
  TOOL_SCHEMAS,
  MAX_ITERATIONS,
  MAX_TOOL_OUTPUT_CHARS,
  MAX_CONTEXT_CHARS,
  AGENT_MODES,
  READ_ONLY_TOOLS,
  IGNORED_DIRS,
  undoSnapshots,
  getModeConfig,
  getToolsForMode,
  isToolAllowed,
  isReadOnlyTool,
  isSafeReadOnlyCommand,
  requiresUserApproval,
  isSensitiveFilePath,
  systemPromptForMode,
  resolveWorkspacePath,
  resolveSafe,
  generateUnifiedDiff,
  previewToolAction,
  validateToolCall,
  stripStreamingChunk,
  stripToolCallBlocks,
  concatStreamChunks,
  parseDualToolCalls,
  sanitizeMessagesForProvider,
  compactConversationHistory,
  executeTool,
  runAgentLoop,
};
