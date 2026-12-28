// 마크다운 문자열을 HTML 문자열로 변환한다. DOM에 의존하지 않는다.
// 본문의 HTML은 모두 이스케이프하므로 결과를 innerHTML에 넣어도 안전하다.

const LINK_SCHEMES = ['http', 'https', 'mailto'];
const IMAGE_SCHEMES = ['http', 'https'];
const MAX_DEPTH = 20; // 인용문·목록 중첩 한도

const FENCE = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^`]*)$/;
const HEADING = /^[ \t]*(#{1,6})(?:[ \t]+(.*))?$/;
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^[ \t]*> ?/;
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;

export function renderMarkdown(text) {
  const lines = String(text)
    .replace(/^﻿/, '')
    .replace(/\u0000/g, '�') // \u0000은 인라인 처리에서 자리표시자로 쓴다
    .replace(/\r\n?/g, '\n')
    .split('\n');
  return renderBlocks(lines, { ids: new Set(), depth: 0, tight: false });
}

export function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── 블록 ─────────────────────────────────────────────

function renderBlocks(lines, ctx) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    if (isBlank(lines[i])) {
      i++;
      continue;
    }
    const block =
      readFence(lines, i) ??
      readHeading(lines, i, ctx) ??
      readRule(lines, i) ??
      readQuote(lines, i, ctx) ??
      readList(lines, i, ctx) ??
      readTable(lines, i) ??
      readParagraph(lines, i, ctx);
    out.push(block.html);
    i = block.next;
  }
  return out.join('\n');
}

function readFence(lines, start) {
  const open = FENCE.exec(lines[start]);
  if (!open) return null;

  const indent = columns(open[1]);
  const fence = open[2];
  const lang = open[3].trim().split(/\s+/)[0];
  const code = [];
  let i = start + 1;

  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    const closes = line.length >= fence.length && line === fence[0].repeat(line.length);
    if (closes) {
      i++;
      break;
    }
    code.push(stripIndent(lines[i], indent));
  }

  const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : '';
  const body = code.length ? escapeHtml(code.join('\n')) + '\n' : '';
  // tabindex: 가로로 긴 코드를 키보드로도 스크롤할 수 있게 한다
  return { html: `<pre tabindex="0"><code${langClass}>${body}</code></pre>`, next: i };
}

function readHeading(lines, start, ctx) {
  const match = HEADING.exec(lines[start]);
  if (!match) return null;

  const level = match[1].length;
  const text = (match[2] ?? '').trim().replace(/(^|[ \t]+)#+$/, '');
  const html = renderInline(text);
  const id = uniqueId(html, ctx.ids);
  return { html: `<h${level} id="${id}">${html}</h${level}>`, next: start + 1 };
}

function readRule(lines, start) {
  return RULE.test(lines[start]) ? { html: '<hr>', next: start + 1 } : null;
}

function readQuote(lines, start, ctx) {
  if (!QUOTE.test(lines[start]) || ctx.depth >= MAX_DEPTH) return null;

  const inner = [];
  let i = start;
  for (; i < lines.length; i++) {
    if (QUOTE.test(lines[i])) {
      inner.push(lines[i].replace(QUOTE, ''));
    } else if (!isBlank(lines[i]) && !isBlank(inner.at(-1)) && !startsBlock(lines, i)) {
      inner.push(lines[i]); // > 를 생략하고 이어 쓴 줄
    } else {
      break;
    }
  }
  const html = renderBlocks(inner, { ...ctx, depth: ctx.depth + 1, tight: false });
  return { html: `<blockquote>\n${html}\n</blockquote>`, next: i };
}

function readList(lines, start, ctx) {
  const first = parseMarker(lines[start]);
  if (!first || ctx.depth >= MAX_DEPTH) return null;

  const items = [];
  let item = null;
  let loose = false;
  let afterBlank = false;
  let i = start;

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line)) {
      item.lines.push('');
      afterBlank = true;
      continue;
    }

    const indent = columns(/^[ \t]*/.exec(line)[0]);
    const marker = parseMarker(line);

    // "1. " 아래에 두 칸만 들여 쓴 목록도 하위 목록으로 인정한다
    if (item && marker && indent >= first.indent + 2) {
      item.offset = Math.min(item.offset, indent);
    }

    if (item && indent >= item.offset) {
      if (afterBlank && indent === item.offset) loose = true;
      item.lines.push(stripIndent(line, item.offset));
    } else if (marker && marker.kind === first.kind && !RULE.test(line)) {
      if (afterBlank) loose = true;
      item = { offset: marker.offset, lines: [marker.content] };
      items.push(item);
    } else if (!afterBlank && !marker && !startsBlock(lines, i)) {
      item.lines.push(line.trimStart()); // 들여쓰기를 생략하고 이어 쓴 줄
    } else {
      break;
    }
    afterBlank = false;
  }

  const inner = { ...ctx, depth: ctx.depth + 1, tight: !loose };
  const body = items.map((it) => `<li>${renderBlocks(it.lines, inner)}</li>`).join('\n');
  const tag = first.number === null ? 'ul' : 'ol';
  const startAttr = first.number !== null && first.number !== 1 ? ` start="${first.number}"` : '';
  return { html: `<${tag}${startAttr}>\n${body}\n</${tag}>`, next: i };
}

function parseMarker(line) {
  const match = LIST_ITEM.exec(line);
  if (!match) return null;

  const [, lead, mark, gap = '', content = ''] = match;
  const indent = columns(lead);
  const gapWidth = content && columns(gap) <= 4 ? columns(gap) : 1;
  const ordered = mark.length > 1;
  return {
    indent,
    content,
    offset: indent + mark.length + gapWidth,
    kind: mark.at(-1), // 기호가 바뀌면 다른 목록으로 본다
    number: ordered ? Number.parseInt(mark, 10) : null,
  };
}

function readTable(lines, start) {
  if (!isTableStart(lines, start)) return null;

  const header = splitRow(lines[start]);
  const aligns = splitRow(lines[start + 1]).map((cell) => {
    if (cell.startsWith(':') && cell.endsWith(':')) return ' class="align-center"';
    return cell.endsWith(':') ? ' class="align-right"' : '';
  });
  const row = (cells, tag) =>
    `<tr>${header
      .map((_, c) => `<${tag}${aligns[c]}>${renderInline(cells[c] ?? '')}</${tag}>`)
      .join('')}</tr>`;

  const body = [];
  let i = start + 2;
  for (; i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i); i++) {
    body.push(row(splitRow(lines[i]), 'td'));
  }

  const tbody = body.length ? `\n<tbody>\n${body.join('\n')}\n</tbody>` : '';
  return {
    html:
      '<div class="table-wrap" tabindex="0" role="region" aria-label="표">' +
      `<table>\n<thead>\n${row(header, 'th')}\n</thead>${tbody}\n</table></div>`,
    next: i,
  };
}

function isTableStart(lines, i) {
  const divider = lines[i + 1];
  if (!lines[i].includes('|') || !divider?.includes('|')) return false;
  const cells = splitRow(divider);
  return cells.every((c) => /^:?-+:?$/.test(c)) && cells.length === splitRow(lines[i]).length;
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function readParagraph(lines, start, ctx) {
  let i = start + 1;
  while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i)) i++;

  const text = lines
    .slice(start, i)
    .map((line) => line.trimStart())
    .join('\n')
    .trimEnd();
  const html = renderInline(text);
  return { html: ctx.tight ? html : `<p>${html}</p>`, next: i };
}

// 문단 중간에 나와도 새 블록을 시작하는 줄인지 확인한다
function startsBlock(lines, i) {
  const line = lines[i];
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true;
  if (isTableStart(lines, i)) return true;
  // "2026. 1. 1." 같은 줄이 목록이 되지 않도록, 번호 목록은 1로 시작할 때만 끼어든다
  const marker = parseMarker(line);
  return Boolean(marker?.content) && (marker.number === null || marker.number === 1);
}

// ── 인라인 ───────────────────────────────────────────

const ESCAPE_OR_CODE = /\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)([\s\S]*?[^`])\2(?!`)/g;
const LINK_TARGET = String.raw`\(\s*((?:[^\s()]|\([^\s()]*\))*)(?:\s+"([^"]*)")?\s*\)`;
const IMAGE = new RegExp(String.raw`!\[([^\[\]]*)\]` + LINK_TARGET, 'g');
const LINK = new RegExp(String.raw`\[((?:[^\[\]]|\[[^\[\]]*\])*)\]` + LINK_TARGET, 'g');

const EMPHASIS = [
  [/\*\*(?=\S)([\s\S]*?\S)\*\*(?!\*)/g, 'strong'],
  [/(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/gu, 'strong'],
  [/~~(?=\S)([\s\S]*?\S)~~/g, 'del'],
  [/\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, 'em'],
  [/(?<![\p{L}\p{N}_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}_])/gu, 'em'],
];

// 완성된 HTML 조각을 자리표시자(\0번호\0)로 바꿔 두고 마지막에 되돌린다.
// 조각 안의 기호가 다시 해석되지 않고, 태그가 서로 어긋나지도 않는다.
function renderInline(text) {
  const stash = [];
  const hold = (html, raw = '') => `\u0000${stash.push({ html, raw }) - 1}\u0000`;
  const restore = (value, key) =>
    value.replace(/\u0000(\d+)\u0000/g, (_, n) => restore(stash[n][key], key));

  const emphasize = (value) => {
    for (const [pattern, tag] of EMPHASIS) {
      value = value.replace(pattern, (_, inner) => hold(`<${tag}>${emphasize(inner)}</${tag}>`, inner));
    }
    return value;
  };

  const titleAttr = (title) =>
    title ? ` title="${escapeHtml(restore(title, 'raw'))}"` : '';

  const marked = text
    .replace(ESCAPE_OR_CODE, (_, escaped, _ticks, code) => {
      if (escaped) return hold(escapeHtml(escaped), escaped);
      let body = code.replace(/\n/g, ' ');
      if (/^ .*[^ ].* $/.test(body)) body = body.slice(1, -1);
      return hold(`<code>${escapeHtml(body)}</code>`, body);
    })
    .replace(/(?: {2,}|\\)\n/g, () => hold('<br>\n', ' '))
    .replace(IMAGE, (_, alt, url, title) => {
      const altText = restore(alt, 'raw');
      const src = safeUrl(restore(url, 'raw'), IMAGE_SCHEMES);
      if (!src) return hold(escapeHtml(altText), altText);
      return hold(
        `<img src="${escapeHtml(src)}" alt="${escapeHtml(altText)}"${titleAttr(title)} loading="lazy">`,
        altText,
      );
    })
    .replace(LINK, (_, label, url, title) => {
      const inner = emphasize(escapeHtml(label));
      const href = safeUrl(restore(url, 'raw'), LINK_SCHEMES);
      if (!href) return hold(inner, label);
      return hold(`<a href="${escapeHtml(href)}"${titleAttr(title)}>${inner}</a>`, label);
    });

  return restore(emphasize(escapeHtml(marked)), 'html');
}

// 허용한 스킴이거나 상대 경로면 주소를, 아니면 빈 문자열을 돌려준다
function safeUrl(url, schemes) {
  // 브라우저는 주소 속 제어 문자를 무시하므로 검사 전에 없앤다
  const clean = url.replace(/[\u0000- \u007F]/g, '');
  const scheme = /^([^/?#]*?):/.exec(clean);
  return !scheme || schemes.includes(scheme[1].toLowerCase()) ? clean : '';
}

// ── 도우미 ───────────────────────────────────────────

function isBlank(line) {
  return line.trim() === '';
}

function columns(whitespace) {
  return whitespace.replace(/\t/g, '    ').length;
}

function stripIndent(line, width) {
  if (width === 0) return line; // 코드 블록의 탭을 그대로 둔다
  const lead = /^[ \t]*/.exec(line)[0];
  if (columns(lead) <= width) return line.slice(lead.length);
  return lead.replace(/\t/g, '    ').slice(width) + line.slice(lead.length);
}

function uniqueId(html, ids) {
  const base =
    html
      .replace(/<[^>]*>|&[#\w]+;/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s+/g, '-') || 'section';
  let id = base;
  for (let n = 1; ids.has(id); n++) id = `${base}-${n}`;
  ids.add(id);
  return id;
}
