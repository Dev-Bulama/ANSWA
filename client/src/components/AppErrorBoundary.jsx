import { Component } from 'react';
import { isChunkError, reloadForNewVersion } from '@/lib/lazyRetry';

/** Shows a way out instead of a blank page when a screen fails to load or crashes. */
export class AppErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    if (isChunkError(error)) reloadForNewVersion();
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
        <div className="max-w-sm space-y-3 text-center">
          <h1 className="text-lg font-semibold">This page didn’t load</h1>
          <p className="text-sm text-muted-foreground">
            A new version may have just been published, or the connection dropped. Reloading usually
            fixes it.
          </p>
          <button
            type="button"
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
