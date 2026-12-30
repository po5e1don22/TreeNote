import MarkdownIt from 'markdown-it';
import type { MarkdownIt as MarkdownItInstance } from 'markdown-it';
import hljs from 'highlight.js';
import katex from 'katex';
import footnote from 'markdown-it-footnote';

import { normalizeCalloutType } from './callouts';
import { isWikilinkResolved } from './wikilinks';
import type Token from 'markdown-it/lib/token.mjs';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Убирает YAML-frontmatter в начале заметки (если он есть). */
export function stripFrontmatter(content: string): string {
  const head = content.startsWith('---\r\n') ? 5 : content.startsWith('---\n') ? 4 : 0;
  if (head === 0) {
    return content;
  }
  let offset = head;
  while (offset <= content.length) {
    const lineEnd = content.indexOf('\n', offset);
    const line = lineEnd === -1 ? content.slice(offset) : content.slice(offset, lineEnd);
    if (line.trimEnd() === '---' || line.trimEnd() === '...') {
      return lineEnd === -1 ? '' : content.slice(lineEnd + 1);
    }
    if (lineEnd === -1) {
      return content;
    }
    offset = lineEnd + 1;
  }
  return content;
}

function highlightCode(code: string, language: string): string {
  if (language && hljs.getLanguage(language)) {
    try {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value;
    } catch {
      // падать из-за подсветки нельзя — покажем код как есть
    }
  }
  return escapeHtml(code);
}

type InlineRule = Parameters<MarkdownItInstance['inline']['ruler']['before']>[2];
type CoreRule = Parameters<MarkdownItInstance['core']['ruler']['before']>[2];

const highlightRule: InlineRule = (state, silent) => {
  const start = state.pos;
  if (state.src.charCodeAt(start) !== 0x3d || state.src.charCodeAt(start + 1) !== 0x3d) {
    return false;
  }
  const end = state.src.indexOf('==', start + 2);
  if (end < 0 || end === start + 2) {
    return false;
  }
  state.pos = end + 2;
  if (!silent) {
    state.push('mark_open', 'mark', 1);
    const text = state.push('text', '', 0);
    text.content = state.src.slice(start + 2, end);
    state.push('mark_close', 'mark', -1);
  }
  return true;
};

const wikilinkRule: InlineRule = (state, silent) => {
  const start = state.pos;
  let bracket = start;
  let embedded = false;
  if (state.src.startsWith('![[', start)) {
    embedded = true;
    bracket = start + 1;
  } else if (!state.src.startsWith('[[', start)) {
    return false;
  }
  const end = state.src.indexOf(']]', bracket + 2);
  if (end < 0) {
    return false;
  }
  const inner = state.src.slice(bracket + 2, end);
  if (!inner.trim() || inner.includes('\n')) {
    return false;
  }
  const [beforeAlias, alias] = inner.split('|');
  const [targetPart, headingPart] = beforeAlias.split('#');
  const target = (targetPart ?? '').trim();
  const heading = (headingPart ?? '').trim();
  const display = (alias ?? '').trim() || target || heading;
  state.pos = end + 2;
  if (!silent) {
    const token = state.push('wikilink', 'span', 0);
    token.content = display;
    token.meta = { target, embedded, alias: (alias ?? '').trim() };
  }
  return true;
};

const tagRule: InlineRule = (state, silent) => {
  const start = state.pos;
  if (state.src.charCodeAt(start) !== 0x23) {
    return false;
  }
  const previous = start > 0 ? state.src[start - 1] : ' ';
  if (!/[\s(]/.test(previous)) {
    return false;
  }
  let end = start + 1;
  while (end < state.src.length && /[\p{L}\p{N}_/-]/u.test(state.src[end] ?? '')) {
    end += 1;
  }
  if (end === start + 1) {
    return false;
  }
  state.pos = end;
  if (!silent) {
    const token = state.push('tag', 'span', 0);
    token.content = state.src.slice(start, end);
  }
  return true;
};

const taskListRule: CoreRule = (state) => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i]?.type !== 'list_item_open') {
      continue;
    }
    let j = i + 1;
    while (
      j < tokens.length &&
      tokens[j]?.type !== 'inline' &&
      tokens[j]?.type !== 'list_item_close'
    ) {
      j += 1;
    }
    const inline = tokens[j];
    if (!inline || inline.type !== 'inline') {
      continue;
    }
    const match = /^\[([ xX])\]\s+/.exec(inline.content);
    if (!match) {
      continue;
    }
    inline.content = inline.content.slice(match[0].length);
    const listItem = tokens[i];
    if (listItem) {
      listItem.meta = {
        ...(listItem.meta as object | null),
        task: match[1]?.toLowerCase() === 'x',
      };
    }
  }
};

interface CalloutMeta {
  group: string;
  icon: string;
  title: string;
  fold: 'closed' | 'open' | null;
  rawType: string;
}

const calloutRule: CoreRule = (state) => {
  const tokens = state.tokens;
  const removals = new Set<number>();
  for (let i = 0; i < tokens.length; i += 1) {
    const open = tokens[i];
    if (open?.type !== 'blockquote_open') {
      continue;
    }
    let j = i + 1;
    while (
      j < tokens.length &&
      tokens[j]?.type !== 'inline' &&
      tokens[j]?.type !== 'blockquote_close'
    ) {
      j += 1;
    }
    const inline = tokens[j];
    if (!inline || inline.type !== 'inline') {
      continue;
    }
    const match = /^\[!([\w-]+)\]([+-])?\s*(.*)(?:\n|$)/.exec(inline.content);
    if (!match) {
      continue;
    }
    const rawType = (match[1] ?? 'note').toLowerCase();
    const style = normalizeCalloutType(rawType);
    const marker = match[2] ?? '';
    const title = (match[3] ?? '').trim() || rawType.charAt(0).toUpperCase() + rawType.slice(1);
    inline.content = inline.content.slice(match[0].length);
    if (!inline.content.trim()) {
      // Заголовок callout уже выводится отдельно — пустой абзац из-под маркера убираем.
      removals.add(j);
      if (tokens[j - 1]?.type === 'paragraph_open') removals.add(j - 1);
      if (tokens[j + 1]?.type === 'paragraph_close') removals.add(j + 1);
    }
    const callout: CalloutMeta = {
      group: style.group,
      icon: style.icon,
      title,
      fold: marker === '-' ? 'closed' : marker === '+' ? 'open' : null,
      rawType,
    };
    open.meta = { ...(open.meta as object | null), callout };
    // Закрывающий blockquote того же уровня получает те же метаданные (для </details>).
    let depth = 0;
    for (let k = i + 1; k < tokens.length; k += 1) {
      const token = tokens[k];
      if (!token) {
        continue;
      }
      if (token.type === 'blockquote_open') {
        depth += 1;
      } else if (token.type === 'blockquote_close') {
        if (depth === 0) {
          token.meta = { ...(token.meta as object | null), callout };
          break;
        }
        depth -= 1;
      }
    }
  }
  if (removals.size > 0) {
    state.tokens = tokens.filter((_, index) => !removals.has(index));
  }
};

type BlockRule = Parameters<MarkdownItInstance['block']['ruler']['before']>[2];

const mathInlineRule: InlineRule = (state, silent) => {
  const start = state.pos;
  if (state.src.charCodeAt(start) !== 0x24 || state.src.charCodeAt(start + 1) === 0x24) {
    return false;
  }
  if (/\s/.test(state.src[start + 1] ?? '')) {
    return false;
  }
  let end = start + 1;
  while (end < state.src.length) {
    const ch = state.src[end];
    if (ch === '\n') {
      return false;
    }
    if (ch === '$' && state.src[end - 1] !== '\\') {
      break;
    }
    end += 1;
  }
  if (end >= state.src.length || end === start + 1) {
    return false;
  }
  state.pos = end + 1;
  if (!silent) {
    const token = state.push('math_inline', 'math', 0);
    token.content = state.src.slice(start + 1, end);
  }
  return true;
};

const mathBlockRule: BlockRule = (state, startLine, endLine, silent) => {
  const pos = state.bMarks[startLine] + state.tShift[startLine];
  const max = state.eMarks[startLine];
  const firstLine = state.src.slice(pos, max).trim();
  if (!firstLine.startsWith('$$')) {
    return false;
  }
  if (silent) {
    return true;
  }
  let content = '';
  let nextLine = startLine;
  if (firstLine.length > 2 && firstLine.endsWith('$$')) {
    content = firstLine.slice(2, -2).trim();
  } else {
    let found = false;
    for (nextLine = startLine + 1; nextLine < endLine; nextLine += 1) {
      const lineStart = state.bMarks[nextLine] + state.tShift[nextLine];
      const lineEnd = state.eMarks[nextLine];
      const text = state.src.slice(lineStart, lineEnd);
      if (text.trim() === '$$') {
        found = true;
        break;
      }
      content += (content ? '\n' : '') + text;
    }
    if (!found) {
      return false;
    }
  }
  state.line = nextLine + 1;
  const token = state.push('math_block', 'math', 0);
  token.block = true;
  token.content = content;
  token.map = [startLine, state.line];
  return true;
};

function stripComments(content: string): string {
  const out: string[] = [];
  let inFence = false;
  let inComment = false;
  for (const line of content.split('\n')) {
    if (!inComment && /^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    let result = '';
    let index = 0;
    while (index < line.length) {
      if (inComment) {
        const close = line.indexOf('%%', index);
        if (close === -1) {
          index = line.length;
        } else {
          inComment = false;
          index = close + 2;
        }
      } else {
        const open = line.indexOf('%%', index);
        if (open === -1) {
          result += line.slice(index);
          index = line.length;
        } else {
          result += line.slice(index, open);
          inComment = true;
          index = open + 2;
        }
      }
    }
    out.push(result);
  }
  return out.join('\n');
}

function renderMath(content: string, displayMode: boolean): string {
  try {
    return katex.renderToString(content, { throwOnError: false, displayMode });
  } catch {
    return escapeHtml(content);
  }
}

export function renderMathHtml(content: string, displayMode = false): string {
  return renderMath(content, displayMode);
}

function createRenderer(): MarkdownItInstance {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    // Как в Obsidian по умолчанию: одиночный перенос строки — это перенос, а не склейка абзаца.
    breaks: true,
    highlight: highlightCode,
  });
  md.inline.ruler.before('emphasis', 'highlight', highlightRule);
  md.inline.ruler.before('link', 'wikilink', wikilinkRule);
  md.inline.ruler.before('emphasis', 'tag', tagRule);
  md.core.ruler.before('inline', 'task_lists', taskListRule);
  md.core.ruler.before('inline', 'callouts', calloutRule);
  md.core.ruler.push('source_lines', sourceLineRule);
  md.inline.ruler.after('escape', 'math_inline', mathInlineRule);
  md.block.ruler.before('fence', 'math_block', mathBlockRule);
  md.use(footnote);

  md.renderer.rules.wikilink = (tokens, idx, _options, env) => {
    const token = tokens[idx];
    const meta = (token?.meta ?? {}) as {
      target?: string;
      embedded?: boolean;
      alias?: string;
    };
    const target = meta.target ?? '';
    if (meta.embedded && /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(target)) {
      const alias = (meta.alias ?? '').trim();
      const numeric = /^(\d+)(?:px)?$/i.exec(alias);
      const width = numeric ? ` width="${numeric[1]}"` : '';
      const alt = numeric ? target : alias || target;
      return `<img class="md-embed" data-attachment="${escapeHtml(target)}" alt="${escapeHtml(alt)}"${width}>`;
    }
    const renderEnv = env as RenderEnv | undefined;
    const titles = renderEnv?.linkTitles;
    let cls = meta.embedded ? 'wikilink wikilink-embed' : 'wikilink';
    if (titles && target && !isWikilinkResolved(titles, target)) {
      cls += ' wikilink-unresolved';
    }
    return `<span class="${cls}" data-target="${escapeHtml(target)}">${escapeHtml(token?.content ?? '')}</span>`;
  };
  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    const src = String(token?.attrGet('src') ?? '');
    const alt = token?.content ?? '';
    if (/^(https?:|data:|blob:)/i.test(src)) {
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`;
    }
    return `<img class="md-embed" data-attachment="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`;
  };
  md.renderer.rules.math_inline = (tokens, idx) => renderMath(tokens[idx]?.content ?? '', false);
  md.renderer.rules.math_block = (tokens, idx) => {
    const token = tokens[idx];
    const line = token?.map ? ` data-source-line="${token.map[0] + 1}"` : '';
    return `<div class="math-block"${line}>${renderMath(token?.content ?? '', true)}</div>\n`;
  };
  md.renderer.rules.tag = (tokens, idx) => {
    return `<span class="tag">${escapeHtml(tokens[idx]?.content ?? '')}</span>`;
  };
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    if (!token) {
      return '';
    }
    const info = md.utils.unescapeAll(token.info ?? '').trim();
    const language = (info.split(/\s+/)[0] ?? '').trim();
    if (language.toLowerCase() === 'mermaid') {
      const sourceLine = token.map ? ` data-source-line="${token.map[0] + 1}"` : '';
      return `<div class="mermaid-diagram"${sourceLine}>${escapeHtml(token.content)}</div>\n`;
    }
    const highlighted = highlightCode(token.content, language);
    const label = escapeHtml(language || 'текст');
    const langClass = language ? `hljs language-${escapeHtml(language)}` : 'hljs';
    const langAttr = language ? ` data-language="${escapeHtml(language)}"` : '';
    const sourceLine = token.map ? ` data-source-line="${token.map[0] + 1}"` : '';
    return (
      `<div class="code-block"${langAttr}${sourceLine}>` +
      `<div class="code-block-header"><button type="button" class="code-block-lang" data-code-copy title="Копировать код">${label}</button>` +
      `<button type="button" class="code-copy-btn" data-code-copy>Копировать</button></div>` +
      `<pre><code class="${langClass}">${highlighted}</code></pre></div>\n`
    );
  };
  md.renderer.rules.list_item_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const meta = (token?.meta ?? null) as { task?: boolean } | null;
    if (meta && typeof meta.task === 'boolean') {
      const renderEnv = env as RenderEnv | undefined;
      const line =
        token?.map && token.map.length > 0 ? token.map[0] + 1 + (renderEnv?.lineOffset ?? 0) : null;
      const lineAttr = line !== null ? ` data-task-line="${line}"` : '';
      return `<li class="task-item"><input class="task-checkbox" type="checkbox"${lineAttr}${meta.task ? ' checked' : ''}> `;
    }
    return self.renderToken(tokens, idx, options);
  };
  md.renderer.rules.blockquote_open = (tokens, idx, options, _env, self) => {
    const token = tokens[idx];
    const meta = (token?.meta ?? null) as { callout?: CalloutMeta } | null;
    const callout = meta?.callout;
    if (!callout) {
      return self.renderToken(tokens, idx, options);
    }
    const titleHtml =
      `<span class="callout-icon">${escapeHtml(callout.icon)}</span>` +
      `<span class="callout-title-text">${escapeHtml(callout.title)}</span>`;
    const sourceLine = token?.map ? ` data-source-line="${token.map[0] + 1}"` : '';
    const attrs = `class="callout callout-${escapeHtml(callout.group)}" data-callout="${escapeHtml(callout.rawType)}"${sourceLine}`;
    if (callout.fold) {
      return `<details ${attrs}${callout.fold === 'open' ? ' open' : ''}><summary class="callout-title">${titleHtml}</summary>\n`;
    }
    return `<blockquote ${attrs}><p class="callout-title">${titleHtml}</p>\n`;
  };
  md.renderer.rules.blockquote_close = (tokens, idx, options, _env, self) => {
    const token = tokens[idx];
    const meta = (token?.meta ?? null) as { callout?: CalloutMeta } | null;
    if (meta?.callout) {
      return meta.callout.fold ? '</details>\n' : '</blockquote>\n';
    }
    return self.renderToken(tokens, idx, options);
  };
  return md;
}

const sourceLineRule: CoreRule = (state) => {
  const env = state.env as RenderEnv | undefined;
  const offset = env?.lineOffset ?? 0;
  for (const token of state.tokens) {
    if (token.map && token.nesting === 1 && token.type.endsWith('_open')) {
      token.attrSet('data-source-line', String(token.map[0] + 1 + offset));
    }
  }
};

type RenderEnv = {
  /** Сдвиг номеров строк при рендере фрагмента без frontmatter/префикса. */
  lineOffset?: number;
  /** Известные заголовки заметок для различения существующих и новых вики-ссылок. */
  linkTitles?: readonly string[];
};

export interface RenderMarkdownOptions {
  linkTitles?: readonly string[];
}

const renderer = createRenderer();

/** Число строк, отрезанных от начала при снятии frontmatter (для карты строк). */
export function frontmatterLineOffset(content: string): number {
  const body = stripFrontmatter(content);
  if (body === content) {
    return 0;
  }
  const removed = content.slice(0, content.length - body.length);
  return removed.split('\n').length - 1;
}

/** Рендерит Markdown заметки в безопасный HTML для режима чтения (сырой HTML отключён). */
export function renderMarkdown(content: string, options: RenderMarkdownOptions = {}): string {
  const lineOffset = frontmatterLineOffset(content);
  const env: RenderEnv = { lineOffset, linkTitles: options.linkTitles };
  return renderer.render(stripComments(stripFrontmatter(content)), env);
}

/** Рендерит инлайн-Markdown (ячейки таблиц, заголовки и т. п.) в безопасный HTML. */
export function renderInlineMarkdown(text: string): string {
  return renderer.renderInline(text);
}

export type { Token };
