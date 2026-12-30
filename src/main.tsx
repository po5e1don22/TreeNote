import '@fontsource-variable/inter';
import '@fontsource-variable/lora';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './styles/index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { applyStoredTheme } from './lib/theme';

applyStoredTheme();

function showFatalError(message: string, detail?: string): void {
  const root = document.getElementById('root');
  if (!root) {
    return;
  }
  root.innerHTML = '';
  const box = document.createElement('pre');
  box.style.cssText =
    'padding:24px;margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.5 monospace;color:#e06c75;';
  box.textContent = `Ошибка интерфейса TreeNote:\n${message}${detail ? `\n\n${detail}` : ''}`;
  root.appendChild(box);
}

window.addEventListener('error', (event) => {
  showFatalError(event.message, event.error instanceof Error ? event.error.stack : undefined);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  showFatalError(
    reason instanceof Error ? reason.message : String(reason),
    reason instanceof Error ? reason.stack : undefined,
  );
});

const root = document.getElementById('root');
if (!root) {
  throw new Error('Не найден корневой элемент #root');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
