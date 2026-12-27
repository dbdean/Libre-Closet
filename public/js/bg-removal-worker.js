/**
 * Top-level ES module Web Worker for @imgly/background-removal.
 * Keeps proxyToWorker: false inside this worker so onnxruntime-web does not
 * spawn nested blob: workers (which hang in Android WebView / HTTP), while
 * keeping all image decoding, ONNX inference, and encoding off the main thread.
 *
 * Web Workers do not inherit the document's <script type="importmap">, so we
 * rewrite the bare 'onnxruntime-web' specifiers in index.mjs to absolute URLs.
 */

let modPromise = null;

const loadBgRemovalModule = () => {
  if (modPromise) return modPromise;
  modPromise = (async () => {
    const origin = self.location.origin;
    const resp = await fetch(`${origin}/modules/background-removal/index.mjs`);
    if (!resp.ok) {
      throw new Error(`Failed to fetch background-removal module: ${resp.status}`);
    }
    const source = await resp.text();
    const rewritten = source
      .replaceAll(
        '"onnxruntime-web/webgpu"',
        `"${origin}/modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs"`,
      )
      .replaceAll(
        '"onnxruntime-web"',
        `"${origin}/modules/onnxruntime-web/dist/ort.all.bundle.min.mjs"`,
      );
    const blobUrl = URL.createObjectURL(
      new Blob([rewritten], { type: 'application/javascript' }),
    );
    try {
      return await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  })();
  return modPromise;
};

const makeConfig = (onProgress) => ({
  publicPath: self.location.origin + '/bg-removal-models/',
  debug: true,
  device: 'gpu',
  proxyToWorker: false,
  model: 'isnet_quint8',
  progress: (key, current, total) => {
    onProgress?.(key, current, total);
  },
});

const preloadConfig = makeConfig(null);

self.addEventListener('message', async (event) => {
  const { id, type, blob } = event.data || {};
  if (type === 'preload') {
    try {
      const { preload } = await loadBgRemovalModule();
      await preload(preloadConfig);
      self.postMessage({ id, type: 'preload-done' });
    } catch (err) {
      self.postMessage({ id, type: 'error', error: err?.message || String(err) });
    }
    return;
  }

  if (type === 'remove') {
    try {
      const { removeBackground } = await loadBgRemovalModule();
      const config = makeConfig((key, current, total) => {
        self.postMessage({ id, type: 'progress', key, current, total });
      });
      const outBlob = await removeBackground(blob, config);
      self.postMessage({ id, type: 'result', blob: outBlob });
    } catch (err) {
      self.postMessage({ id, type: 'error', error: err?.message || String(err) });
    }
  }
});
