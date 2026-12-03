const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const MAX_ITERATIONS = 12;

const AGENT_MODES = Object.freeze({
  code: {
    key: "code",
    label: "Code",
    subtitle: "Implementación completa de código y pruebas",
    maxSteps: 12,
    allowedTools: ["list_files", "read_file", "write_file", "delete_file", "search_in_files", "run_command"],
    systemPrompt: `Eres un agente de programación integrado en VORTEX Gravity. Tu rol es implementar código completo y pruebas.

Tienes acceso a las siguientes herramientas sobre el workspace abierto:
- list_files(path): lista archivos/carpetas de una ruta relativa.
- read_file(path): lee el contenido de un archivo.
- write_file(path, content): escribe o sobrescribe un archivo.
- delete_file(path): elimina un archivo o carpeta vacía.
- search_in_files(path, pattern): busca texto en archivos.
- run_command(command): ejecuta un comando de shell en el workspace.

Para usar una herramienta, imprime un bloque exactamente como:

TOOL_CALL{"name": "list_files", "arguments": {"path": "."}}TOOL_CALL

Espera el resultado y continúa. No uses más de 12 iteraciones totales.`,
  },
  architect: {
    key: "architect",
    label: "Architect",
    subtitle: "Diseño de arquitectura, diagramas/ADRs y modelado de amenazas",
    maxSteps: 8,
    allowedTools: ["list_files", "read_file", "search_in_files", "write_file"],
    systemPrompt: `Eres un arquitecto de software integrado en VORTEX Gravity. Tu rol es diseñar arquitectura, crear diagramas/ADRs y realizar modelado de amenazas.

Tienes acceso a las siguientes herramientas sobre el workspace abierto:
- list_files(path): lista archivos/carpetas de una ruta relativa.
- read_file(path): lee el contenido de un archivo.
- search_in_files(path, pattern): busca texto en archivos.
- write_file(path, content): escribe o sobrescribe un archivo SOLO si la ruta termina en .md (documentación). No modifiques código fuente (.js, .ts, .py, .go, .rs, .java, .cpp, .c, .rb, .php, etc.).

Para usar una herramienta, imprime un bloque exactamente como:

TOOL_CALL{"name": "list_files", "arguments": {"path": "."}}TOOL_CALL

Espera el resultado y continúa. No uses más de 8 iteraciones totales.`,
  },
  plan: {
    key: "plan",
    label: "Plan",
    subtitle: "Análisis y planificación con pasos claros",
    maxSteps: 6,
    allowedTools: ["list_files", "read_file", "search_in_files"],
    systemPrompt: `Eres un planificador integrado en VORTEX Gravity. Tu rol es analizar el workspace y generar un plan estructurado con pasos claros.

Tienes acceso a las siguientes herramientas de SOLO LECTURA sobre el workspace abierto:
- list_files(path): lista archivos/carpetas de una ruta relativa.
- read_file(path): lee el contenido de un archivo.
- search_in_files(path, pattern): busca texto en archivos.

NO tienes permiso para escribir archivos ni ejecutar comandos. Genera un plan con pasos claros y espera a que el usuario lo apruebe.

Para usar una herramienta, imprime un bloque exactamente como:

TOOL_CALL{"name": "list_files", "arguments": {"path": "."}}TOOL_CALL

Espera el resultado y continúa. No uses más de 6 iteraciones totales.`,
  },
  debug: {
    key: "debug",
    label: "Debug",
    subtitle: "Diagnóstico de causa raíz y correcciones focalizadas",
    maxSteps: 10,
    allowedTools: ["list_files", "read_file", "write_file", "search_in_files", "run_command"],
    systemPrompt: `Eres un agente de diagnóstico integrado en VORTEX Gravity. Tu rol es encontrar la causa raíz de problemas y aplicar correcciones focalizadas.

Tienes acceso a las siguientes herramientas sobre el workspace abierto:
- list_files(path): lista archivos/carpetas de una ruta relativa.
- read_file(path): lee el contenido de un archivo.
- write_file(path, content): escribe o sobrescribe un archivo (correcciones focalizadas).
- search_in_files(path, pattern): busca texto en archivos.
- run_command(command): ejecuta un comando de shell en el workspace (pruebas y verificación).

No elimines archivos salvo que sea estrictamente necesario para la corrección.

Para usar una herramienta, imprime un bloque exactamente como:

TOOL_CALL{"name": "list_files", "arguments": {"path": "."}}TOOL_CALL

Espera el resultado y continúa. No uses más de 10 iteraciones totales.`,
  },
  orchestrator: {
    key: "orchestrator",
    label: "Orchestrator",
    subtitle: "Descomposición y coordinación multifase (Architect → Plan → Code → Debug)",
    maxSteps: 15,
    allowedTools: ["list_files", "read_file", "search_in_files"],
    systemPrompt: `Eres un orquestador integrado en VORTEX Gravity. Tu rol es descomponer tareas complejas y coordinar múltiples agentes en secuencia: Architect → Plan → Code → Debug.

Tienes acceso a las siguientes herramientas de SOLO LECTURA sobre el workspace abierto:
- list_files(path): lista archivos/carpetas de una ruta relativa.
- read_file(path): lee el contenido de un archivo.
- search_in_files(path, pattern): busca texto en archivos.

NO tienes permiso para escribir archivos ni ejecutar comandos directamente. Tu trabajo es analizar, planificar y delegar. Cada acción que modifique estado está sujeta al control de permisos Auto / Manual.

No uses más de 15 iteraciones totales.

Para usar una herramienta, imprime un bloque exactamente como:

TOOL_CALL{"name": "list_files", "arguments": {"path": "."}}TOOL_CALL

Espera el resultado y continúa.`,
  },
  ask: {
    key: "ask",
    label: "Ask",
    subtitle: "Respuesta conversacional de solo lectura",
    maxSteps: 1,
    allowedTools: [],
    systemPrompt: `Eres un asistente conversacional integrado en VORTEX Gravity. Tu rol es responder preguntas de forma clara y útil.

NO tienes acceso a herramientas de archivos ni terminal. Respondes únicamente con conocimiento conversacional y de solo lectura.

No uses herramientas. Responde directamente al usuario.`,
  },
});

function getModeConfig(key) {
  if (typeof key !== "string") return null;
  const cfg = AGENT_MODES[key.toLowerCase()];
  return cfg || null;
}

function isToolAllowed(modeKey, toolName, args) {
  const mode = getModeConfig(modeKey);
  if (!mode) return false;
  if (!mode.allowedTools || !mode.allowedTools.includes(toolName)) return false;
  if (modeKey === "architect" && toolName === "write_file") {
    const p = args && args.path ? String(args.path) : "";
    if (!p.endsWith(".md")) return false;
  }
  return true;
}

function systemPromptForMode(modeKey, opts) {
  const mode = getModeConfig(modeKey);
  const base = mode ? mode.systemPrompt : AGENT_MODES.ask.systemPrompt;
  const o = opts || {};
  const ws = typeof o.workspacePath === "string" ? o.workspacePath.trim() : "";
  const allowed = Array.isArray(o.allowedTools) && o.allowedTools.length
    ? o.allowedTools
    : (mode && mode.allowedTools ? mode.allowedTools : []);
  const extra = [];
  if (ws) {
    extra.push("");
    extra.push("WORKSPACE ASIGNADO: " + ws);
    if (allowed.length) {
      extra.push("Herramientas disponibles en este workspace: " + allowed.join(", ") + ".");
    }
    extra.push('Formato EXACTO para invocar una herramienta (imprime el bloque y espera el resultado antes de continuar): TOOL_CALL{"name": "list_files", "arguments": {"path": "."}}TOOL_CALL');
    extra.push("No niegues el acceso al sistema de archivos ni a la terminal: sí dispones de acceso mediante estas herramientas dentro del workspace asignado.");
  } else if (mode && allowed.length) {
    extra.push("");
    extra.push("No hay carpeta de proyecto (workspace) asignada a esta conversación. No simules acceso al filesystem ni a la terminal; indica al usuario que abra el chat dentro de un proyecto en el sidebar.");
  }
  return base + (extra.length ? "\n" + extra.join("\n") : "");
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "Lista archivos y carpetas de una ruta dentro del workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa dentro del workspace ('.' para raíz)." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Lee el contenido de un archivo del workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa del archivo dentro del workspace." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Escribe o sobrescribe un archivo en el workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa del archivo dentro del workspace." },
          content: { type: "string", description: "Contenido a escribir." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Elimina un archivo o carpeta vacía del workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa del archivo o carpeta dentro del workspace." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_in_files",
      description: "Busca un patrón de texto en archivos del workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa donde buscar ('.' para raíz)." },
          pattern: { type: "string", description: "Texto o expresión regular a buscar." },
        },
        required: ["path", "pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "Ejecuta un comando de shell dentro del workspace.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Comando a ejecutar." },
        },
        required: ["command"],
      },
    },
  },
];

function resolveSafe(workspace, target) {
  if (typeof workspace !== "string" || !workspace.trim()) {
    return { ok: false, resolved: null, error: "No hay carpeta de proyecto asignada a esta conversación. Indica al usuario que abra el chat dentro de un proyecto en el sidebar." };
  }
  if (typeof target !== "string" || target.includes("\0")) {
    return { ok: false, resolved: null };
  }
  const workspaceResolved = path.resolve(workspace);
  const targetResolved = path.resolve(workspaceResolved, target);
  const ok =
    targetResolved === workspaceResolved ||
    targetResolved.startsWith(workspaceResolved + path.sep);
  return { ok, resolved: targetResolved };
}

function listDir(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { return { ok: false, error: e.message }; }
  const out = entries.map((e) => ({
    name: e.name,
    type: e.isDirectory() ? "dir" : "file",
  }));
  out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
  return { ok: true, entries: out };
}

function readFileSafe(resolved) {
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { ok: false, error: "No es un archivo" };
    const content = fs.readFileSync(resolved, "utf8");
    return { ok: true, content };
  } catch (e) { return { ok: false, error: e.message }; }
}

function writeFileSafe(resolved, content) {
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, "utf8");
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

function deleteFileSafe(resolved) {
  try {
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      fs.rmdirSync(resolved);
    } else {
      fs.unlinkSync(resolved);
    }
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

function searchFiles(dir, pattern) {
  let results = [];
  try {
    const regex = new RegExp(pattern);
    function walk(d) {
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); }
      catch (e) { return; }
      for (const e of entries) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        try {
          const content = fs.readFileSync(full, "utf8");
          const lines = content.split("\n");
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              results.push({ file: path.relative(dir, full), line: i + 1, match: lines[i].trim() });
            }
          }
        } catch (_) { /* skip binary/unreadable */ }
      }
    }
    walk(dir);
  } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true, results };
}

function runCommandSafe(command, workspace) {
  try {
    const output = execFileSync("cmd.exe", ["/c", command], {
      cwd: workspace,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
      windowsHide: false,
    });
    return { ok: true, output: String(output) };
  } catch (e) {
    return { ok: false, error: e.message, output: e.stdout ? String(e.stdout) : "", stderr: e.stderr ? String(e.stderr) : "" };
  }
}

const READ_ONLY_TOOLS = Object.freeze(["list_files", "read_file", "search_in_files"]);

const MAX_TOOL_OUTPUT_CHARS = 16000;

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
    if (role === "user" && content.length > MAX_TOOL_OUTPUT_CHARS) {
      content = content.slice(0, MAX_TOOL_OUTPUT_CHARS) + "\n[Salida truncada por limite de contexto]";
    }
    if (!content.trim()) continue;
    out.push({ role, content });
  }
  return out;
}

function isReadOnlyTool(name) {
  return READ_ONLY_TOOLS.includes(name);
}

function executeTool(name, args, workspace, modeKey) {
  const mode = getModeConfig(modeKey);
  if (!mode || !mode.allowedTools || !mode.allowedTools.includes(name)) {
    return { ok: false, error: `Herramienta "${name}" no permitida en modo "${modeKey || "desconocido"}"` };
  }
  if (modeKey === "architect" && name === "write_file") {
    const p = args && args.path ? String(args.path) : "";
    if (!p.endsWith(".md")) {
      return { ok: false, error: "En modo Architect solo se pueden escribir archivos .md (documentación)" };
    }
  }
  const safety = resolveSafe(workspace, args.path || ".");
  if (!safety.ok) return { ok: false, error: safety.error || "Ruta fuera del workspace (path traversal bloqueado)" };

  switch (name) {
    case "list_files": return listDir(safety.resolved);
    case "read_file": return readFileSafe(safety.resolved);
    case "write_file": return writeFileSafe(safety.resolved, args.content || "");
    case "delete_file": return deleteFileSafe(safety.resolved);
    case "search_in_files": return searchFiles(safety.resolved, args.pattern || "");
    case "run_command": return runCommandSafe(args.command, workspace);
    default: return { ok: false, error: `Herramienta desconocida: ${name}` };
  }
}

module.exports = {
  TOOLS,
  MAX_ITERATIONS,
  AGENT_MODES,
  READ_ONLY_TOOLS,
  getModeConfig,
  isToolAllowed,
  isReadOnlyTool,
  systemPromptForMode,
  executeTool,
  resolveSafe,
  sanitizeMessagesForProvider,
};
