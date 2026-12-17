import React, { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const CHUNK_LOAD_ERROR_PATTERNS: RegExp[] = [
  /ChunkLoadError/i,
  /Loading (?:CSS )?chunk [\w-]+ failed/i,
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Unable to preload CSS/i
];

let lazyGeneration = 0;

export function getLazyGeneration(): number {
  return lazyGeneration;
}

/**
 * Advances the lazy-wrapper generation so React drops previously rejected
 * `React.lazy` cached payloads and attempts a fresh dynamic import on retry.
 */
export function resetLazyComponentCache(): void {
  lazyGeneration += 1;
}

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error
        ? String((error as { message?: unknown }).message ?? '')
        : String(error);
  const combined = `${name} ${message}`;
  return CHUNK_LOAD_ERROR_PATTERNS.some(pattern => pattern.test(combined));
}

export interface RetryImportOptions {
  retries?: number;
  retryDelayMs?: number;
  onRetry?: (attempt: number, error: unknown) => void;
}

export function createRetryableImport<T>(
  importer: () => Promise<T>,
  options: RetryImportOptions = {}
): () => Promise<T> {
  const maxRetries = Math.max(0, options.retries ?? 1);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 250);

  return async () => {
    let attempt = 0;
    while (true) {
      try {
        return await importer();
      } catch (error) {
        if (attempt >= maxRetries) {
          throw error;
        }
        attempt += 1;
        options.onRetry?.(attempt, error);
        if (retryDelayMs > 0) {
          await new Promise<void>(resolve => setTimeout(resolve, retryDelayMs));
        }
      }
    }
  };
}

export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  options?: RetryImportOptions
): ComponentType<React.ComponentProps<T>> {
  const retryable = createRetryableImport(importer, options);
  let cachedGen = -1;
  let cachedLazy: LazyExoticComponent<T> | null = null;

  const LazyRetryWrapper: ComponentType<React.ComponentProps<T>> = (
    props: React.ComponentProps<T>
  ) => {
    if (!cachedLazy || cachedGen !== lazyGeneration) {
      cachedGen = lazyGeneration;
      cachedLazy = lazy(retryable);
    }
    const ResolvedLazyComponent = cachedLazy as ComponentType<React.ComponentProps<T>>;
    return React.createElement(ResolvedLazyComponent, props);
  };

  return LazyRetryWrapper;
}

export function tryOnceChunkPageReload(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  storageKey: string,
  reloadFn: () => void
): boolean {
  if (!storage) {
    reloadFn();
    return true;
  }
  try {
    if (storage.getItem(storageKey) === '1') {
      return false;
    }
    storage.setItem(storageKey, '1');
  } catch {
    // Proceed even if storage is blocked in private browsing
  }
  reloadFn();
  return true;
}
