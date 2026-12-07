import { lazy } from 'react';

const RELOAD_KEY = 'chunk-reload-at';

/**
 * Reload the page once when a code chunk can't be fetched: after a deploy the old page asks for files
 * that no longer exist, and while the host restarts the app a request can fail. Guarded so a real
 * outage doesn't loop (at most once a minute).
 */
export function reloadForNewVersion() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage blocked: reload anyway (worst case, once per failure).
  }
  window.location.reload();
  return true;
}

export const isChunkError = (err) =>
  /dynamically imported module|Importing a module script failed|Failed to fetch|ChunkLoadError|error loading dynamically/i.test(
    String(err?.message ?? err),
  );

/** React.lazy with two quick retries before giving up (then a reload, then the error screen). */
export function lazyRetry(load) {
  return lazy(async () => {
    for (let i = 0; ; i++) {
      try {
        return await load();
      } catch (err) {
        if (i >= 2 || !isChunkError(err)) {
          if (isChunkError(err) && reloadForNewVersion()) return new Promise(() => {});
          throw err;
        }
        await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
  });
}
