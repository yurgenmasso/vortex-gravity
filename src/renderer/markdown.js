/* ============================================================
   VORTEX Gravity — Renderizador Markdown con sanitización XSS
   Todo texto crudo se escapa antes de inyectar cualquier etiqueta.
   Enlaces: solo esquemas http:/https:, rel="noopener noreferrer".
   ============================================================ */

function escHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const INLINE_CODE = /`([^`\n]+)`/g;
const BOLD = /\*\*(?!\s)([^*\n]+?)\*\*/g;
const ITALIC = /(?<!\w)\*(?!\s)([^*\n]+?)\*(?!\w)/g;
// Texto del link + URL capturada por separado para validar esquema
const LINK = /\[([^\]]*)\]\s*\(([^)]*)\)/g;

function isSafeUrl(url) {
  try {
    const u = new URL(url.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch (_) {
    return false;
  }
}

export function renderInline(text) {
  // 1. Escape TOTAL del texto crudo primero (nunca confiar en el LLM)
  let out = escHtml(text);
  // 2. Enlaces: validar esquema http/https, escapar texto y URL, rel seguro
  out = out.replace(LINK, (m, linkText, url) => {
    const safeText = escHtml(linkText);
    if (!isSafeUrl(url)) {
      return safeText; // rechazar javascript:, data:, file:, vbscript:...
    }
    return `<a href="${escAttr(url)}" target="_blank" rel="noopener noreferrer">${safeText}</a>`;
  });
  // 3. Negrita / cursiva / código inline (contenido ya escapado)
  out = out.replace(BOLD, '<strong>$1</strong>');
  out = out.replace(ITALIC, '<em>$1</em>');
  out = out.replace(INLINE_CODE, '<code>$1</code>');
  return out;
}

export function markdown(text) {
  const blocks = splitBlocks(text);
  let html = "";
  for (const block of blocks) {
    html += renderBlock(block);
  }
  return html;
}

function splitBlocks(text) {
  const blocks = [];
  let current = [];
  let inFence = false;
  let fenceLang = "";

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      if (!inFence) {
        flush();
        inFence = true;
        fenceLang = escAttr(line.slice(3).trim());
        current = [line];
      } else {
        current.push(line);
        blocks.push({ type: "fence", lang: fenceLang, lines: current });
        current = [];
        inFence = false;
        fenceLang = "";
      }
      continue;
    }
    if (inFence) {
      current.push(line);
      continue;
    }
    if (/^\s*$/.test(line)) {
      flush();
      current = [];
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;

  function flush() {
    if (!current.length) return;
    blocks.push({ type: "text", lines: current });
    current = [];
  }
}

function renderBlock(b) {
  if (b.type === "fence") {
    const code = b.lines.slice(1, -1).join("\n");
    const lang = b.lang || "text";
    return `
<div class="code-wrap">
  <button class="copy-btn" data-code="${escAttr(code)}" title="Copiar">Copiar</button>
  <pre class="lang-${escAttr(lang)}"><code>${escHtml(code)}</code></pre>
</div>`;
  }
  const joined = b.lines.join("\n");
  const trimmedStart = joined.trimStart();
  if (/^#{1,6}\s/.test(trimmedStart)) {
    const m = /^(#{1,6})\s+(.*)/.exec(trimmedStart);
    const level = m[1].length;
    const content = renderInline(m[2]);
    return `<h${level}>${content}</h${level}>`;
  }
  if (/^>\s/.test(trimmedStart)) {
    const content = b.lines.map((l) => renderInline(l.replace(/^>\s*/, ""))).join("<br>");
    return `<blockquote>${content}</blockquote>`;
  }
  if (/^(\*|-|\+)\s/.test(trimmedStart)) {
    const items = b.lines.map((l) => {
      const m = /^(\*|-|\+)\s+(.*)/.exec(l);
      return `<li>${renderInline(m ? m[2] : l)}</li>`;
    }).join("");
    return `<ul>${items}</ul>`;
  }
  if (/^\d+\.\s/.test(trimmedStart)) {
    const items = b.lines.map((l) => {
      const m = /^(\d+)\.\s+(.*)/.exec(l);
      return `<li>${renderInline(m ? m[2] : l)}</li>`;
    }).join("");
    return `<ol>${items}</ol>`;
  }
  if (/^---+\s*$/.test(trimmedStart)) return "<hr>";
  return `<p>${renderInline(joined)}</p>`;
}
