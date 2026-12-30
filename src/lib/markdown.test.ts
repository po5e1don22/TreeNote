import { describe, expect, it } from 'vitest';

import { renderInlineMarkdown, renderMarkdown, stripFrontmatter } from './markdown';

describe('stripFrontmatter', () => {
  it('removes leading YAML frontmatter only', () => {
    expect(stripFrontmatter('---\ntags: [a]\n---\n# Заголовок\nТекст')).toBe('# Заголовок\nТекст');
    expect(stripFrontmatter('# Заголовок\n---\nТекст')).toBe('# Заголовок\n---\nТекст');
    expect(stripFrontmatter('---\nбез закрытия\nТекст')).toBe('---\nбез закрытия\nТекст');
  });
});

describe('renderMarkdown', () => {
  it('renders headings, emphasis, tables and escapes raw HTML', () => {
    const html = renderMarkdown(
      '# Заголовок\n\n**жирный** и *курсив*\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n<script>alert(1)</script>',
    );
    expect(html).toContain('<h1 data-source-line="1">Заголовок</h1>');
    expect(html).toContain('<strong>жирный</strong>');
    expect(html).toContain('<em>курсив</em>');
    expect(html).toContain('<table data-source-line="5">');
    expect(html).not.toContain('<script>');
  });

  it('renders Obsidian-style extensions: highlight, wikilinks, tags, tasks, callouts', () => {
    const html = renderMarkdown(
      'Текст ==важный==, ссылка [[Идеи|мысли]], тег #работа.\n\n- [ ] задача\n- [x] сделано\n\n> [!warning] Внимание\n> осторожно',
    );
    expect(html).toContain('<mark>важный</mark>');
    expect(html).toContain('class="wikilink" data-target="Идеи">мысли</span>');
    expect(html).toContain('<span class="tag">#работа</span>');
    expect(html).toContain('class="task-item"');
    expect(html).toContain('type="checkbox" data-task-line="3"> задача');
    expect(html).toContain('type="checkbox" data-task-line="4" checked> сделано');
    expect(html).toContain('class="callout callout-warning" data-callout="warning"');
    expect(html).toContain('callout-title-text">Внимание</span>');
    expect(html).toContain('callout-icon">!</span>');
  });

  it('renders math, comments, footnotes, mermaid and autolinks', () => {
    const html = renderMarkdown(
      'Формула $E = mc^2$ и сноска[^1].\n\n$$\n\\int_0^1 x^2 dx\n$$\n\n%%скрытый комментарий%% видимый текст\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n<https://example.com>\n\n[^1]: Текст сноски.',
    );
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="math-block"');
    expect(html).not.toContain('скрытый комментарий');
    expect(html).toContain('видимый текст');
    expect(html).toContain('class="footnotes"');
    expect(html).toContain('Текст сноски.');
    expect(html).toContain('class="mermaid-diagram"');
    expect(html).toContain('href="https://example.com"');
  });

  it('renders image embeds and attachments as data-attachment', () => {
    const html = renderMarkdown('![[схема.png|420]]\n\n![](attachments/фото.jpg)');
    expect(html).toContain('data-attachment="схема.png"');
    expect(html).toContain('width="420"');
    expect(html).toContain('data-attachment="attachments/%D1%84%D0%BE%D1%82%D0%BE.jpg"');
  });

  it('supports callout aliases and foldable callouts', () => {
    const html = renderMarkdown(
      '> [!hint]- Подсказка\n> Скрытый текст\n\n> [!danger] Опасно\n> Текст',
    );
    expect(html).toContain(
      '<details class="callout callout-tip" data-callout="hint" data-source-line="1"><summary class="callout-title">',
    );
    expect(html).toContain('Скрытый текст');
    expect(html).toContain('</details>');
    expect(html).toContain('class="callout callout-danger" data-callout="danger"');
  });

  it('marks unresolved wikilinks and keeps task lines accurate with frontmatter and callouts', () => {
    const content = '---\ntitle: Тест\n---\n\n> [!todo] Дела\n> - [ ] пункт\n\n[[Есть]] и [[Нет]]';
    const html = renderMarkdown(content, { linkTitles: ['Есть'] });
    expect(html).toContain('class="wikilink" data-target="Есть"');
    expect(html).toContain('class="wikilink wikilink-unresolved" data-target="Нет"');
    expect(html).toContain('data-task-line="6"');
    expect(html).toContain('<p data-source-line="8">');
  });

  it('renders inline markdown for table cells', () => {
    const html = renderInlineMarkdown('**План** и `код`, ==идеи==');
    expect(html).toContain('<strong>План</strong>');
    expect(html).toContain('<code>код</code>');
    expect(html).toContain('<mark>идеи</mark>');
  });

  it('highlights fenced code with language label and copy button', () => {
    const html = renderMarkdown('```js\nconst x = 1;\n```');
    expect(html).toContain('class="code-block" data-language="js"');
    expect(html).toContain(
      'class="code-block-lang" data-code-copy title="Копировать код">js</button>',
    );
    expect(html).toContain('data-code-copy');
    expect(html).toContain('<pre><code class="hljs language-js">');
    expect(html).toContain('hljs-keyword');
  });

  it('keeps single line breaks and separates callout title from its text', () => {
    const html = renderMarkdown('строка один\nстрока два\n\n> [!note] Заголовок\n> Текст цитаты');
    expect(html).toContain('строка один<br>');
    expect(html).toContain('строка два');
    expect(html).toContain('callout-title-text">Заголовок</span>');
    expect(html).toContain('<p data-source-line="4">Текст цитаты</p>');
    expect(html).toContain('<p data-source-line="4">Текст цитаты</p>');
  });
});
