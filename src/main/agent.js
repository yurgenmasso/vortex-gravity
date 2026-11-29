const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const MAX_ITERATIONS = 12;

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

function executeTool(name, args, workspace) {
  const safety = resolveSafe(workspace, args.path || ".");
  if (!safety.ok) return { ok: false, error: "Ruta fuera del workspace (path traversal bloqueado)" };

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

function xmlFallbackSystemPrompt(mode) {
  const base = `Eres un agente de programación integrado en VORTEX Gravity. Tienes acceso a herramientas para operar sobre el workspace abierto.

Herramientas disponibles:
- list_files(path): lista archivos/carpetas de una ruta relativa.
- read_file(path): lee el contenido de un archivo.
- write_file(path, content): escribe o sobrescribe un archivo.
- delete_file(path): elimina un archivo o carpeta vacía.
- search_in_files(path, pattern): busca texto en archivos.
- run_command(command): ejecuta un comando de shell en el workspace.

Para usar una herramienta, imprime un bloque exactamente como:

<tool_call>
{"name": "list_files", "arguments": {"path": "."}}
</tool_call>

Espera el resultado y continúa. No uses más de ${MAX_ITERATIONS} iteraciones totales.

Modo actual: ${mode}.`;

  if (mode === "Ask") {
    return base + "\nEn modo Ask solo respondes de forma conversacional y de solo lectura. No escribas archivos a menos que el usuario lo pida explícitamente.";
  }
  if (mode === "Plan") {
    return base + "\nEn modo Plan analiza el workspace y genera un plan estructurado con pasos claros. No ejecutes nada aún; espera a que el usuario apruebe.";
  }
  if (mode === "Code") {
    return base + "\nEn modo Code ejecuta el bucle multi-paso usando las herramientas para cumplir la tarea del usuario.";
  }
  return base;
}

module.exports = { TOOLS, MAX_ITERATIONS, executeTool, xmlFallbackSystemPrompt, resolveSafe };
