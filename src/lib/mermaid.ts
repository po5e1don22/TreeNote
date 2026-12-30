let mermaidLoader: Promise<(typeof import('mermaid'))['default']> | null = null;

/** Рендерит Mermaid-диаграммы внутри контейнера (ленивая загрузка библиотеки). */
export async function renderMermaidDiagrams(container: HTMLElement | null): Promise<void> {
  if (!container) {
    return;
  }
  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>('.mermaid-diagram:not([data-processed="true"])'),
  );
  if (nodes.length === 0) {
    return;
  }
  try {
    mermaidLoader ??= import('mermaid').then((mod) => mod.default);
    const mermaid = await mermaidLoader;
    const dark = document.documentElement.dataset.theme === 'dark';
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: dark ? 'dark' : 'default',
    });
    for (const node of nodes) {
      const source = node.textContent ?? '';
      const id = `mermaid-${Math.random().toString(36).slice(2)}`;
      try {
        const { svg } = await mermaid.render(id, source);
        node.innerHTML = svg;
        node.dataset.processed = 'true';
      } catch {
        node.classList.add('mermaid-error');
        node.dataset.processed = 'true';
      }
    }
  } catch {
    // библиотека недоступна — оставляем исходный текст
  }
}
