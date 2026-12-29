import '@fontsource-variable/inter';
import '@fontsource-variable/lora';
import '@fontsource-variable/jetbrains-mono';
import './styles/index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { applyStoredTheme } from './lib/theme';

applyStoredTheme();

const root = document.getElementById('root');
if (!root) {
  throw new Error('Не найден корневой элемент #root');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
