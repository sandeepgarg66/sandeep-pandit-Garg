import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import {
  isChunkLoadError,
  resetLazyComponentCache,
  tryOnceChunkPageReload
} from '../../lib/lazyWithRetry';

const CHUNK_RELOAD_STORAGE_KEY = 'sp_chunk_reload_attempted';

export const RouteLoadingFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    className="min-h-screen flex flex-col items-center justify-center bg-[#0B0F19] px-6 text-center"
  >
    <div className="glass-panel px-8 py-6 rounded-2xl border border-white/10 space-y-3 max-w-sm w-full">
      <div
        aria-hidden="true"
        className="w-8 h-8 border-2 border-[#FF8C32] border-t-transparent rounded-full animate-spin mx-auto"
      />
      <p className="text-sm font-medium text-slate-200">
        पृष्ठ लोड हो रहा है…
      </p>
      <p className="text-xs text-slate-400">
        Loading workspace…
      </p>
    </div>
  </div>
);

export const ModalLoadingFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    className="fixed inset-0 z-[75] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
  >
    <div className="glass-panel px-6 py-5 rounded-2xl border border-white/10 flex items-center gap-3 shadow-2xl">
      <div
        aria-hidden="true"
        className="w-5 h-5 border-2 border-[#FF8C32] border-t-transparent rounded-full animate-spin shrink-0"
      />
      <span className="text-xs font-medium text-slate-200">
        लोड हो रहा है… / Loading dialog…
      </span>
    </div>
  </div>
);

interface ChunkLoadErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

interface ChunkLoadErrorBoundaryState {
  error: Error | null;
}

export class ChunkLoadErrorBoundary extends React.Component<
  ChunkLoadErrorBoundaryProps,
  ChunkLoadErrorBoundaryState
> {
  state: ChunkLoadErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ChunkLoadErrorBoundaryState {
    return { error };
  }

  handleRetry = (): void => {
    resetLazyComponentCache();
    this.props.onReset?.();
    this.setState({ error: null });
  };

  handleReloadPage = (): void => {
    if (typeof window === 'undefined') return;
    const reloaded = tryOnceChunkPageReload(
      window.sessionStorage,
      CHUNK_RELOAD_STORAGE_KEY,
      () => window.location.reload()
    );
    if (!reloaded) {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const networkChunkFailure = isChunkLoadError(error);

    return (
      <div
        role="alert"
        aria-live="assertive"
        className="min-h-screen flex items-center justify-center bg-[#0B0F19] px-6 py-12"
      >
        <div className="glass-panel max-w-md w-full p-6 sm:p-8 rounded-2xl border border-amber-500/30 bg-slate-900/90 text-center space-y-5 shadow-2xl">
          <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400">
            <AlertTriangle className="w-6 h-6" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h1 className="text-lg font-bold text-white">
              {networkChunkFailure
                ? 'मॉड्यूल लोड नहीं हो सका / Page failed to load'
                : 'अस्थायी त्रुटि हुई / Temporary display error'}
            </h1>
            <p className="text-xs leading-relaxed text-slate-300">
              {networkChunkFailure
                ? 'धीमे इंटरनेट या नए अपडेट के कारण यह भाग लोड नहीं हो पाया। कृपया पुनः प्रयास करें। (Connection interrupted or app updated while loading this view.)'
                : 'इस स्क्रीन को प्रदर्शित करने में समस्या आई। कृपया पुनः प्रयास करें या पेज रीलोड करें। (Unable to render this view cleanly. Try retrying or reloading.)'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 justify-center pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-[#ff9c4f] text-slate-950 font-bold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>पुनः प्रयास करें / Retry Loading</span>
            </button>
            <button
              type="button"
              onClick={this.handleReloadPage}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-slate-100 font-semibold text-xs transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>पेज रीलोड करें / Reload Page</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
