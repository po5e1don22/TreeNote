export interface CalloutStyle {
  /** Канонический тип для CSS-класса (callout-note, callout-warning, …). */
  group: string;
  /** Символ-иконка в заголовке. */
  icon: string;
}

const CALLOUTS: Record<string, CalloutStyle> = {
  note: { group: 'note', icon: '✎' },
  abstract: { group: 'abstract', icon: '≡' },
  summary: { group: 'abstract', icon: '≡' },
  tldr: { group: 'abstract', icon: '≡' },
  info: { group: 'info', icon: 'i' },
  todo: { group: 'todo', icon: '☑' },
  tip: { group: 'tip', icon: '✦' },
  hint: { group: 'tip', icon: '✦' },
  important: { group: 'tip', icon: '✦' },
  success: { group: 'success', icon: '✓' },
  check: { group: 'success', icon: '✓' },
  done: { group: 'success', icon: '✓' },
  question: { group: 'question', icon: '?' },
  help: { group: 'question', icon: '?' },
  faq: { group: 'question', icon: '?' },
  warning: { group: 'warning', icon: '!' },
  caution: { group: 'warning', icon: '!' },
  attention: { group: 'warning', icon: '!' },
  failure: { group: 'failure', icon: '✕' },
  fail: { group: 'failure', icon: '✕' },
  missing: { group: 'failure', icon: '✕' },
  danger: { group: 'danger', icon: '⚡' },
  error: { group: 'danger', icon: '⚡' },
  bug: { group: 'bug', icon: '◆' },
  example: { group: 'example', icon: '≣' },
  quote: { group: 'quote', icon: '❝' },
  cite: { group: 'quote', icon: '❝' },
};

/** Приводит тип callout-блока (включая алиасы Obsidian) к каноническому стилю. */
export function normalizeCalloutType(raw: string): CalloutStyle {
  return CALLOUTS[raw.trim().toLowerCase()] ?? { group: 'note', icon: '✎' };
}
