import { useCallback, useEffect, useState } from 'react';

export function useTheme() {
  const [theme, setThemeState] = useState(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  );
  const setTheme = useCallback((t) => {
    document.documentElement.classList.toggle('dark', t === 'dark');
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* ignore */
    }
    setThemeState(t);
  }, []);
  return { theme, setTheme, toggle: () => setTheme(theme === 'dark' ? 'light' : 'dark') };
}

/** Apply branding colours from platform settings to CSS variables. */
export function useBrandColors(branding) {
  useEffect(() => {
    if (!branding?.primaryColor) return;
    document.documentElement.style.setProperty('--primary', branding.primaryColor);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', branding.primaryColor);
    if (branding.faviconUrl)
      document.querySelector('link[rel="icon"]')?.setAttribute('href', branding.faviconUrl);
  }, [branding?.primaryColor, branding?.faviconUrl]);
}
