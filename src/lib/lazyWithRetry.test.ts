import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRetryableImport,
  getLazyGeneration,
  isChunkLoadError,
  resetLazyComponentCache,
  tryOnceChunkPageReload
} from './lazyWithRetry.ts';

test('isChunkLoadError recognizes dynamic import and chunk load failures across browsers', () => {
  assert.equal(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/abc.js')), true);
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(Object.assign(new Error('Loading chunk 42 failed.'), { name: 'ChunkLoadError' })), true);
  assert.equal(isChunkLoadError(new Error('Loading CSS chunk main failed.')), true);
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/style.css')), true);

  assert.equal(isChunkLoadError(new Error('Network offline')), false);
  assert.equal(isChunkLoadError(null), false);
});

test('createRetryableImport retries transient dynamic import failure once and resolves cleanly', async () => {
  let calls = 0;
  let retriesObserved = 0;
  const factory = createRetryableImport(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError('Failed to fetch dynamically imported module');
      }
      return { default: () => null };
    },
    {
      retries: 1,
      retryDelayMs: 0,
      onRetry: attempt => {
        retriesObserved = attempt;
      }
    }
  );

  const loaded = await factory();
  assert.equal(calls, 2);
  assert.equal(retriesObserved, 1);
  assert.equal(typeof loaded.default, 'function');
});

test('createRetryableImport propagates error after exhausting retries', async () => {
  let calls = 0;
  const factory = createRetryableImport(
    async () => {
      calls += 1;
      throw new Error('Loading chunk 7 failed.');
    },
    { retries: 1, retryDelayMs: 0 }
  );

  await assert.rejects(factory, /Loading chunk 7 failed/);
  assert.equal(calls, 2);
});

test('resetLazyComponentCache advances generation counter so cached lazy rejections clear', () => {
  const before = getLazyGeneration();
  resetLazyComponentCache();
  const after = getLazyGeneration();
  assert.equal(after, before + 1);
});

test('tryOnceChunkPageReload enforces single reload guard per sessionStorage key', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    }
  };
  let reloads = 0;

  assert.equal(tryOnceChunkPageReload(mockStorage, 'reload_key', () => { reloads += 1; }), true);
  assert.equal(reloads, 1);
  assert.equal(tryOnceChunkPageReload(mockStorage, 'reload_key', () => { reloads += 1; }), false);
  assert.equal(reloads, 1);
});
