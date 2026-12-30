/**
 * Client-side background removal for garment photo uploads.
 *
 * Runs @imgly/background-removal in a Web Worker (ONNX + WASM) before the
 * form submits, injecting the processed webp into a hidden nobgPhoto field.
 * On any failure the form submits unchanged — the server-side fallback path
 * handles generation lazily on first /file/nobg/ request.
 *
 * Models are served from /bg-removal-models/ (@imgly/background-removal-data
 * installed from the IMG.LY CDN tarball — no runtime CDN required).
 */

let activeProgressHandler = null;

export const isBgRemovalEnabled = () => localStorage.getItem('bgRemovalEnabled') !== 'false';

const config = {
  publicPath: location.origin + '/bg-removal-models/',
  debug: true,
  // @imgly/background-removal handles graceful degradation to WASM if navigator.gpu WebGPU is unavailable
  // when set to 'gpu'.
  device: 'gpu',
  // Avoid ort.env.wasm.proxy=true (nested blob: worker), which can hang silently in Android WebView / HTTP.
  proxyToWorker: false,
  // Note when webgpu is used the 'isnet_quint8' 8bit floating point model gets converted at
  // runtime to fp16. Some overhead is incurred in this conversion step.
  model: 'isnet_quint8',
  // Can output to a given format. Notably though webp incurs
  // a compute burden on the client to convert in `imageEncode`.
  // Leave to the default 'image/png' to bypass this.
  // output: { format: 'image/webp', quality: 0.9 },
  // Stable callback required because init() is memoized by config shape.
  progress: (key, current, total) => {
    activeProgressHandler?.(key, current, total);
  },
};

const updateStatusText = (bgStatus, bgStatusText, key) => {
  if (!bgStatus || !bgStatusText) return;

  if (key.startsWith('fetch:') && bgStatus.dataset.textDownloading) {
    bgStatusText.textContent = bgStatus.dataset.textDownloading;
    return;
  }
  if (key === 'compute:decode' && bgStatus.dataset.textDecoding) {
    bgStatusText.textContent = bgStatus.dataset.textDecoding;
    return;
  }
  if (key === 'compute:inference' && bgStatus.dataset.textInference) {
    bgStatusText.textContent = bgStatus.dataset.textInference;
    return;
  }
  if (key === 'compute:mask' && bgStatus.dataset.textMask) {
    bgStatusText.textContent = bgStatus.dataset.textMask;
    return;
  }
  if (key === 'compute:encode' && bgStatus.dataset.textEncoding) {
    bgStatusText.textContent = bgStatus.dataset.textEncoding;
  }
};

const MAX_MASK_SIZE = 1080;

/**
 * Centre-pads (and downscales if larger than 1080px) a Blob into a square PNG
 * OffscreenCanvas blob. Matches the server's 1080x1080 storage cap so mobile
 * devices don't run ONNX inference or mask-editor buffers on multi-megapixel
 * camera photos, while keeping restore-brush coordinates aligned.
 * @param {Blob} blob
 * @returns {Promise<Blob>}
 */
const squarePadBlobMainThread = async (blob) => {
  const bitmap = await createImageBitmap(blob);
  const maxDim = Math.max(bitmap.width, bitmap.height);
  const scale = maxDim > MAX_MASK_SIZE ? MAX_MASK_SIZE / maxDim : 1;
  const size = Math.round(maxDim * scale);
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    bitmap,
    Math.floor((size - width) / 2),
    Math.floor((size - height) / 2),
    width,
    height,
  );
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.95 });
};

let squarePadWorker = null;
let squarePadJobId = 0;
const squarePadPending = new Map();

const getSquarePadWorker = () => {
  if (squarePadWorker || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return squarePadWorker;
  }
  try {
    const worker = new Worker('/js/square-pad-worker.js');
    worker.addEventListener('message', (event) => {
      const { id, blob, error } = event.data || {};
      const entry = squarePadPending.get(id);
      if (!entry) return;
      squarePadPending.delete(id);
      if (error) entry.reject(new Error(error));
      else entry.resolve(blob);
    });
    worker.addEventListener('error', (err) => {
      for (const entry of squarePadPending.values()) {
        entry.reject(err);
      }
      squarePadPending.clear();
      squarePadWorker = null;
    });
    squarePadWorker = worker;
  } catch {
    squarePadWorker = null;
  }
  return squarePadWorker;
};

const squarePadBlob = async (blob) => {
  const worker = getSquarePadWorker();
  if (!worker) return squarePadBlobMainThread(blob);
  try {
    return await new Promise((resolve, reject) => {
      const id = ++squarePadJobId;
      squarePadPending.set(id, { resolve, reject });
      worker.postMessage({ id, blob, maxSize: MAX_MASK_SIZE });
    });
  } catch {
    return squarePadBlobMainThread(blob);
  }
};

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

let mainThreadModPromise = null;
const getMainThreadMod = () => {
  if (!mainThreadModPromise) {
    mainThreadModPromise = import('/modules/background-removal/index.mjs');
  }
  return mainThreadModPromise;
};

let bgWorker = null;
let bgWorkerJobId = 0;
const bgWorkerPending = new Map();

const getBgWorker = () => {
  if (bgWorker || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return bgWorker;
  }
  try {
    const worker = new Worker('/js/bg-removal-worker.js', { type: 'module' });
    worker.addEventListener('message', (event) => {
      const { id, type, key, current, total, blob, error } = event.data || {};
      const entry = bgWorkerPending.get(id);
      if (!entry) return;
      if (type === 'progress') {
        activeProgressHandler?.(key, current, total);
        return;
      }
      bgWorkerPending.delete(id);
      if (type === 'error') {
        entry.reject(new Error(error || 'Background removal worker error'));
      } else {
        entry.resolve(blob);
      }
    });
    worker.addEventListener('error', (err) => {
      for (const entry of bgWorkerPending.values()) {
        entry.reject(err);
      }
      bgWorkerPending.clear();
      bgWorker = null;
    });
    bgWorker = worker;
  } catch {
    bgWorker = null;
  }
  return bgWorker;
};

const removeBackground = async (blob, cfg) => {
  const worker = getBgWorker();
  if (worker) {
    try {
      return await new Promise((resolve, reject) => {
        const id = ++bgWorkerJobId;
        bgWorkerPending.set(id, { resolve, reject });
        worker.postMessage({ id, type: 'remove', blob });
      });
    } catch (err) {
      console.warn('[bg-removal] Worker failed, falling back to main thread:', err);
    }
  }
  const mod = await getMainThreadMod();
  return mod.removeBackground(blob, cfg);
};

import { openMaskEditor } from '/js/mask-editor.js';

export const initBackgroundRemoval = async () => {
  try {
    const worker = getBgWorker();
    if (worker) {
      await new Promise((resolve, reject) => {
        const id = ++bgWorkerJobId;
        bgWorkerPending.set(id, { resolve, reject });
        worker.postMessage({ id, type: 'preload' });
      });
      console.log('Asset preloading succeeded');
      return;
    }
    const mod = await getMainThreadMod();
    mod.preload(config).then(() => {
      console.log('Asset preloading succeeded');
    });
  } catch (err) {
    // Package failed to load (old browser, no ES module support, etc.)
    // Leave the form as-is; server fallback will handle it.
    console.warn('[bg-removal] Failed to load background-removal module:', err);
    return;
  }
};

export const wireUpPhotoInput = async () => {
  const photoInput = document.getElementById('photoInput');
  const nobgInput = document.getElementById('nobgPhotoInput');
  const photoForm = document.getElementById('photoUploadForm');
  const submitBtn = document.getElementById('photoBtn');
  const bgStatus = document.getElementById('bgStatus');
  const bgStatusText = document.getElementById('bgStatusText');
  const bgStatusHint = document.getElementById('bgStatusHint');

  if (!photoInput || !nobgInput) return;

  let activeUploadRunId = 0;
  let pendingCropParam = null;

  photoForm?.addEventListener('htmx:configRequest', (e) => {
    if (!pendingCropParam) return;
    const sep = e.detail.path.includes('?') ? '&' : '?';
    e.detail.path = `${e.detail.path}${sep}crop=${pendingCropParam}`;
    pendingCropParam = null;
  });

  photoInput.addEventListener('change', async function () {
    nobgInput.value = '';
    pendingCropParam = null;

    const file = photoInput.files?.[0];
    if (!file) return;

    const runId = ++activeUploadRunId;
    const dialog = document.getElementById('maskEditorDialog');
    const section = document.getElementById('maskEditorSection');
    const wasSectionHidden = Boolean(section?.classList.contains('hidden'));
    if (wasSectionHidden) section.classList.remove('hidden');
    if (dialog && !dialog.open) dialog.showModal();
    if (bgStatus) bgStatus.classList.remove('hidden');
    if (bgStatusText) {
      bgStatusText.textContent = bgStatus?.dataset.textDecoding || 'Loading image…';
    }
    if (bgStatusHint) bgStatusHint.textContent = '';

    await nextFrame();
    const squareBlob = await squarePadBlob(file);
    if (runId !== activeUploadRunId || (dialog && !dialog.open)) {
      if (bgStatus) bgStatus.classList.add('hidden');
      if (wasSectionHidden && section) section.classList.add('hidden');
      return;
    }

    const squareFile = new File([squareBlob], file.name || 'photo.webp', {
      type: 'image/webp',
    });

    const autoMask = isBgRemovalEnabled();
    let stillWorkingTimer = null;
    let fallbackTimers = [];

    const hideBgStatus = () => {
      if (stillWorkingTimer) {
        clearTimeout(stillWorkingTimer);
        stillWorkingTimer = null;
      }
      fallbackTimers.forEach(clearTimeout);
      fallbackTimers = [];
      activeProgressHandler = null;
      if (bgStatus) bgStatus.classList.add('hidden');
    };

    let autoMaskPromise = null;
    if (autoMask) {
      if (bgStatus) bgStatus.classList.remove('hidden');

      if (bgStatusText && bgStatus?.dataset.textDefault) {
        bgStatusText.textContent = bgStatus.dataset.textDefault;
      }
      if (bgStatusHint && bgStatus?.dataset.textHintTypical) {
        bgStatusHint.textContent = bgStatus.dataset.textHintTypical;
      }

      stillWorkingTimer = setTimeout(() => {
        if (bgStatusHint && bgStatus?.dataset.textHintSlow) {
          bgStatusHint.textContent = bgStatus.dataset.textHintSlow;
        }
      }, 5000);

      // Fallback timeline when progress events are sparse.
      const fallbackStages = [
        { delayMs: 700, textKey: 'textDownloading' },
        { delayMs: 1800, textKey: 'textDecoding' },
        { delayMs: 3200, textKey: 'textInference' },
        { delayMs: 5600, textKey: 'textMask' },
        { delayMs: 7600, textKey: 'textEncoding' },
      ];
      let latestProgressEventAt = Date.now();
      fallbackTimers = fallbackStages.map(({ delayMs, textKey }) =>
        setTimeout(() => {
          if (Date.now() - latestProgressEventAt < 1500) return;
          const stageText = bgStatus?.dataset[textKey];
          if (stageText && bgStatusText) bgStatusText.textContent = stageText;
        }, delayMs),
      );

      activeProgressHandler = (key) => {
        latestProgressEventAt = Date.now();
        if (key.startsWith('compute:')) {
          fallbackTimers.forEach(clearTimeout);
        }
        updateStatusText(bgStatus, bgStatusText, key);
      };

      autoMaskPromise = removeBackground(squareFile, config);
    } else {
      hideBgStatus();
    }

    if (submitBtn) submitBtn.disabled = true;

    try {
      // Show the scaled image immediately without a mask; if automask is enabled,
      // autoMaskPromise updates the editor in-place when background removal finishes.
      const editedBlob = await openMaskEditor(
        squareFile,
        squareFile,
        null,
        (maskedBlob) => removeBackground(maskedBlob, config),
        {
          autoMaskPromise,
          onAutoMaskSettled: () => {
            if (runId === activeUploadRunId) hideBgStatus();
          },
        },
      );

      if (runId !== activeUploadRunId) return;

      if (!editedBlob) {
        // User dismissed/cancelled the dialog without applying.
        photoInput.value = '';
        nobgInput.value = '';
        pendingCropParam = null;
        if (wasSectionHidden && section) section.classList.add('hidden');
        return;
      }

      const dt = new DataTransfer();
      dt.items.add(new File([editedBlob], 'nobg.webp', { type: 'image/webp' }));
      nobgInput.files = dt.files;

      if (editedBlob.cropRect) {
        const { x, y, size } = editedBlob.cropRect;
        pendingCropParam = `${x.toFixed(4)},${y.toFixed(4)},${size.toFixed(4)}`;
      }

      if (photoForm?.dataset.localSelfie === 'true') {
        const cropParam = pendingCropParam;
        pendingCropParam = null;
        photoForm.dispatchEvent(
          new CustomEvent('local-selfie-submit', {
            detail: {
              photoFile: photoInput.files?.[0] || null,
              nobgFile: nobgInput.files?.[0] || null,
              cropParam,
            },
          }),
        );
      } else if (photoForm) {
        if (submitBtn) submitBtn.disabled = false;
        if (typeof photoForm.requestSubmit === 'function') {
          photoForm.requestSubmit();
        } else if (submitBtn) {
          submitBtn.click();
        }
      } else if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.click();
      }
    } catch (err) {
      console.warn('[bg-removal] Processing failed:', err);
      nobgInput.value = '';
      pendingCropParam = null;
    } finally {
      if (runId === activeUploadRunId) {
        hideBgStatus();
      }
    }
  });

  console.log('wired up photo input for background removal');
};

/**
 * Wires up the edit-mask button on the garment image.
 * Fetches the existing original + nobg images, opens the mask editor,
 * then POSTs only the updated nobg variant to nobgUploadUrl.
 * @param {string} fileName - The stored filename of the photo.
 * @param {number} entityId - The entity's database ID.
 * @param {string} [nobgUploadUrl] - Target URL for the updated nobg variant.
 */
export const wireUpEditMaskBtn = async (
  fileName,
  entityId,
  nobgUploadUrl = `/wardrobe/${entityId}/nobg`,
) => {
  const btn = document.getElementById('editMaskBtn');
  if (!btn) return;

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const dialog = document.getElementById('maskEditorDialog');
    const section = document.getElementById('maskEditorSection');
    const canvas = document.getElementById('maskEditorCanvas');
    const bgStatus = document.getElementById('bgStatus');
    const bgStatusText = document.getElementById('bgStatusText');
    const bgStatusHint = document.getElementById('bgStatusHint');

    // Open the dialog immediately with a loading overlay so the tap feels instant.
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (section?.classList.contains('hidden')) section.classList.remove('hidden');
    if (bgStatusText) {
      bgStatusText.textContent = bgStatus?.dataset.textDecoding || 'Loading image…';
    }
    if (bgStatusHint) bgStatusHint.textContent = '';
    if (bgStatus) bgStatus.classList.remove('hidden');
    if (dialog && !dialog.open) dialog.showModal();
    await nextFrame();

    let aborted = false;
    const onEarlyClose = () => {
      aborted = true;
    };
    dialog?.addEventListener('close', onEarlyClose, { once: true });

    try {
      const [origResp, nobgResp, cropResp] = await Promise.all([
        fetch(`/file/${fileName}`),
        fetch(`/file/nobg-full/${fileName}`, { cache: 'no-store' }),
        fetch(`/file/crop/${fileName}`, { cache: 'no-store' }).catch(() => null),
      ]);
      const [origBlob, nobgBlob] = await Promise.all([
        origResp.blob(),
        nobgResp.blob(),
      ]);
      let initialCrop = null;
      if (cropResp?.ok) {
        initialCrop = await cropResp.json().catch(() => null);
      }

      // Square-pad the original to match the layout used during initial upload,
      // so the restore brush samples from the correct pixel positions.
      const squaredBlob = await squarePadBlob(origBlob);
      if (aborted) return;

      dialog?.removeEventListener('close', onEarlyClose);
      if (bgStatus) bgStatus.classList.add('hidden');

      const squaredFile = new File([squaredBlob], fileName, { type: 'image/webp' });

      const editedBlob = await openMaskEditor(
        squaredFile,
        nobgBlob,
        initialCrop,
        (maskedBlob) => removeBackground(maskedBlob, config),
      );

      // openMaskEditor resolves with null on Cancel/Close or the exact nobgBlob reference on Skip.
      if (!editedBlob || editedBlob === nobgBlob) return;

      const formData = new FormData();
      formData.append('nobgPhoto', new File([editedBlob], 'nobg.webp', { type: 'image/webp' }));
      let targetUrl = nobgUploadUrl;
      if (editedBlob.cropRect) {
        const { x, y, size } = editedBlob.cropRect;
        const sep = targetUrl.includes('?') ? '&' : '?';
        targetUrl = `${targetUrl}${sep}crop=${x.toFixed(4)},${y.toFixed(4)},${size.toFixed(4)}`;
      }
      await fetch(targetUrl, { method: 'POST', body: formData });
      // Refresh the browser's cached nobg entries so list views show the edit immediately.
      fetch(`/file/nobg/${fileName}`, { cache: 'reload' }).catch(() => {});
      fetch(`/file/nobg-full/${fileName}`, { cache: 'reload' }).catch(() => {});

      // Display the server-cropped result (nobg is served with Cache-Control: no-store).
      const img = btn.closest('figure')?.querySelector('img');
      if (img) {
        img.src = `/file/nobg/${fileName}?t=${Date.now()}`;
      }
    } catch (err) {
      console.warn('[edit-mask] Failed:', err);
    } finally {
      dialog?.removeEventListener('close', onEarlyClose);
      if (bgStatus) bgStatus.classList.add('hidden');
      btn.disabled = false;
    }
  });
};

export default {
  isBgRemovalEnabled,
  initBackgroundRemoval,
  wireUpPhotoInput,
  wireUpEditMaskBtn,
};

// Preload clientside background removal models
(() => initBackgroundRemoval())();
