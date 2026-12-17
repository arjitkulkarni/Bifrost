import { useSyncExternalStore } from 'react';

/**
 * Light/dark theme. The single source of truth is `<html data-theme>`, which the inline script in
 * index.html sets before first paint. A module store (no context provider) lets the landing page,
 * the app shell and the scene share it without pulling a provider into the entry chunk.
 */

export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'bf-theme';
const THEME_COLOR: Record<Theme, string> = { light: '#f6f8fc', dark: '#06080d' };

const listeners = new Set<() => void>();

const readTheme = (): Theme =>
  document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';

function applyTheme(theme: Theme) {
  if (readTheme() === theme) return;
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
  for (const listener of listeners) listener();
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked; the choice then lasts until the page closes.
  }
  applyTheme(theme);
}

const toggleTheme = () => setTheme(readTheme() === 'dark' ? 'light' : 'dark');

// Keep other open tabs in step.
window.addEventListener('storage', (e) => {
  if (e.key === THEME_STORAGE_KEY) applyTheme(e.newValue === 'dark' ? 'dark' : 'light');
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTheme(): { theme: Theme; setTheme: (theme: Theme) => void; toggle: () => void } {
  const theme = useSyncExternalStore(subscribe, readTheme);
  return { theme, setTheme, toggle: toggleTheme };
}
