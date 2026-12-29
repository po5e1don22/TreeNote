import { invoke } from '@tauri-apps/api/core';

/**
 * Единственное место вызова Tauri-команд из фронтенда.
 * Команды ядра возвращают типизированные данные; все ошибки приходят строками.
 */

/** Версия Rust-ядра (крейт treenote-core). */
export function getCoreVersion(): Promise<string> {
  return invoke<string>('core_version');
}
