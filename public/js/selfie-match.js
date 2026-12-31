import {
  pipeline,
  env,
  RawImage,
} from '/js/transformers.bundle.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: '/modules/transformers-ort/ort-wasm-simd-threaded.asyncify.mjs',
  wasm: '/modules/transformers-ort/ort-wasm-simd-threaded.asyncify.wasm',
};
env.backends.onnx.wasm.proxy = false;

const SEG_MODEL = 'Xenova/segformer_b2_clothes';
const EMB_MODEL = 'Marqo/marqo-fashionSigLIP';
const DB_NAME = 'libre-closet-selfie-match-v2';
const STORE_NAME = 'embeddings_v3';
const MODEL_CACHE_STORE = 'models';
const CONFIRMED_STORE = 'confirmed_v1';

// Map SegFormer ATR clothing labels to Libre-Closet garment categories
const SLOT_CATEGORY_MAP = {
  'Upper-clothes': ['tops', 'Layers', 'outerwear', 'dresses'],
  Pants: ['bottoms'],
  Skirt: ['bottoms'],
  Dress: ['dresses', 'tops'],
  Shoes: ['footwear'],
  Hat: ['accessories'],
  Belt: ['accessories'],
  Sunglasses: ['accessories'],
  Scarf: ['accessories'],
  Bag: ['bags'],
};

let segPipelinePromise = null;
let embPipelinePromise = null;

// --- IndexedDB Helpers ---
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 4);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
      if (!req.result.objectStoreNames.contains(MODEL_CACHE_STORE)) {
        req.result.createObjectStore(MODEL_CACHE_STORE, { keyPath: 'key' });
      }
      if (!req.result.objectStoreNames.contains(CONFIRMED_STORE)) {
        req.result.createObjectStore(CONFIRMED_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// IndexedDB-backed model cache so ONNX models persist even on non-HTTPS origins
// where window.caches (Cache API) is unavailable.
env.useCustomCache = true;
env.customCache = {
  async match(request) {
    const key = typeof request === 'string' ? request : request.url;
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(MODEL_CACHE_STORE, 'readonly');
        const req = tx.objectStore(MODEL_CACHE_STORE).get(key);
        req.onsuccess = () => {
          const row = req.result;
          if (!row) return resolve(undefined);
          resolve(
            new Response(row.data, {
              status: 200,
              headers: {
                'content-type': row.contentType || 'application/octet-stream',
              },
            }),
          );
        };
        req.onerror = () => resolve(undefined);
      });
    } catch {
      return undefined;
    }
  },
  async put(request, response) {
    const key = typeof request === 'string' ? request : request.url;
    try {
      const data = await response.clone().arrayBuffer();
      const contentType =
        response.headers.get('content-type') || 'application/octet-stream';
      const db = await openDb();
      await new Promise((resolve) => {
        const tx = db.transaction(MODEL_CACHE_STORE, 'readwrite');
        tx.objectStore(MODEL_CACHE_STORE).put({ key, data, contentType });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (err) {
      console.warn('Failed to cache model file in IndexedDB:', err);
    }
  },
};

async function loadAllEmbeddings() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const map = new Map();
      for (const row of req.result) {
        map.set(row.id, {
          id: row.id,
          fileName: row.fileName,
          vector: new Float32Array(row.vector),
          hist: row.hist ? new Float32Array(row.hist) : null,
        });
      }
      resolve(map);
    };
    req.onerror = () => reject(req.error);
  });
}

async function saveEmbedding(id, fileName, vector, hist) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      id,
      fileName,
      vector: Array.from(vector),
      hist: hist ? Array.from(hist) : null,
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadConfirmedSamples() {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(CONFIRMED_STORE, 'readonly');
      const req = tx.objectStore(CONFIRMED_STORE).getAll();
      req.onsuccess = () => {
        const map = new Map();
        for (const row of req.result || []) {
          map.set(
            row.id,
            (row.samples || []).map((s) => ({
              vector: new Float32Array(s.vector),
              hist: s.hist ? new Float32Array(s.hist) : null,
            })),
          );
        }
        resolve(map);
      };
      req.onerror = () => resolve(new Map());
    });
  } catch {
    return new Map();
  }
}

async function saveConfirmedSample(id, vector, hist) {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(CONFIRMED_STORE, 'readwrite');
      const store = tx.objectStore(CONFIRMED_STORE);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result?.samples || [];
        const next = [
          ...existing,
          { vector: Array.from(vector), hist: hist ? Array.from(hist) : null },
        ].slice(-5);
        store.put({ id, samples: next });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (err) {
    console.warn('Failed to save confirmed sample:', err);
  }
}

function scoreItemWithConfirmed(
  item,
  cropVec,
  bboxVec,
  cropHist,
  emb,
  confirmedSamples,
  inOutfitBoost = 0,
) {
  const visMasked = cosineSimilarity(cropVec, emb.vector);
  const visBbox = cosineSimilarity(bboxVec, emb.vector);
  const colSim = emb.hist ? cosineSimilarity(cropHist, emb.hist) : 0;
  let best =
    0.55 * visMasked +
    0.35 * visBbox +
    0.1 * colSim -
    (item.archived ? 0.03 : 0) +
    inOutfitBoost;

  const samples = confirmedSamples?.get(item.id);
  if (samples && samples.length > 0) {
    for (const s of samples) {
      const sVis = cosineSimilarity(cropVec, s.vector);
      const sCol = s.hist ? cosineSimilarity(cropHist, s.hist) : 0;
      const sScore =
        0.85 * sVis +
        0.15 * sCol -
        (item.archived ? 0.03 : 0) +
        inOutfitBoost;
      if (sScore > best) best = sScore;
    }
  }
  return best;
}

async function hasCachedEmbedding(id, fileName) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(Boolean(req.result && req.result.fileName === fileName));
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

async function hasModelCached(modelId) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(MODEL_CACHE_STORE, 'readonly');
      const req = tx.objectStore(MODEL_CACHE_STORE).getAllKeys();
      req.onsuccess = () => {
        const keys = req.result || [];
        resolve(keys.some((k) => typeof k === 'string' && k.includes(modelId) && k.endsWith('.onnx')));
      };
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

// --- Model Loaders ---
function makeProgressCallback(statusEl, progressEl, label) {
  return (info) => {
    if (!info) return;
    if (info.status === 'progress' && typeof info.progress === 'number') {
      progressEl.classList.remove('hidden');
      progressEl.max = 100;
      progressEl.value = Math.round(info.progress);
      const mb = info.total
        ? ` (${(info.loaded / 1048576).toFixed(1)} / ${(info.total / 1048576).toFixed(1)} MB)`
        : '';
      statusEl.textContent = `Downloading ${label}: ${Math.round(info.progress)}%${mb}`;
    } else if (info.status === 'initiate') {
      progressEl.classList.remove('hidden');
      progressEl.removeAttribute('value');
      statusEl.textContent = `Preparing ${label} (${info.file || 'model'})...`;
    } else if (info.status === 'ready') {
      statusEl.textContent = `${label} ready.`;
    }
  };
}

async function createPipelineWithFallback(task, model, progressCallback) {
  let hasWebGpu = false;
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      hasWebGpu = Boolean(adapter);
    } catch {
      hasWebGpu = false;
    }
  }
  if (hasWebGpu) {
    try {
      return await pipeline(task, model, {
        device: 'webgpu',
        dtype: 'q8',
        progress_callback: progressCallback,
      });
    } catch (err) {
      console.warn(`WebGPU init failed for ${model}, falling back to WASM:`, err);
    }
  }
  return pipeline(task, model, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: progressCallback,
  });
}

function getSegPipeline(statusEl, progressEl) {
  if (!segPipelinePromise) {
    segPipelinePromise = createPipelineWithFallback(
      'image-segmentation',
      SEG_MODEL,
      makeProgressCallback(statusEl, progressEl, 'SegFormer clothing model'),
    ).catch((err) => {
      segPipelinePromise = null;
      throw err;
    });
  }
  return segPipelinePromise;
}

function getEmbPipeline(statusEl, progressEl) {
  if (!embPipelinePromise) {
    embPipelinePromise = createPipelineWithFallback(
      'image-feature-extraction',
      EMB_MODEL,
      makeProgressCallback(statusEl, progressEl, 'FashionSigLIP vision model'),
    ).catch((err) => {
      embPipelinePromise = null;
      throw err;
    });
  }
  return embPipelinePromise;
}

// --- Math & Image Helpers ---
function cosineSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function normalizeVector(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

async function embedRawImage(extractor, rawImg) {
  const output = await extractor(rawImg, { pooling: 'mean', normalize: true });
  return normalizeVector(output.data);
}

function computeColorHistFromCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const bins = new Float32Array(64);
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    if (a < 128) continue;
    if (r > 245 && g > 245 && b > 245) continue;
    const idx = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
    bins[idx] += 1;
    total++;
  }
  if (total > 0) normalizeVector(bins);
  return normalizeVector(bins);
}

async function loadImageAsCanvas(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  const scale = Math.min(size / bitmap.width, size / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
  bitmap.close();
  return canvas;
}

async function urlToResizedCanvas(url, maxDim = 768) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load selfie (HTTP ${res.status})`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas;
}

async function fileToResizedCanvas(file, maxDim = 768) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  return canvas;
}

function erodeMask(maskData, width, height) {
  const out = new Uint8Array(maskData.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (
        maskData[idx] > 0 &&
        maskData[idx - 1] > 0 &&
        maskData[idx + 1] > 0 &&
        maskData[idx - width] > 0 &&
        maskData[idx + width] > 0
      ) {
        out[idx] = 255;
      }
    }
  }
  return out;
}

function extractMaskedCrop(selfieCanvas, maskData, width, height, useMask = true) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (maskData[y * width + x] > 0) {
        count++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (count < width * height * 0.001 || maxX < minX) return null;

  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const pad = Math.round(Math.max(boxW, boxH) * 0.06);
  const side = Math.max(boxW, boxH) + pad * 2;

  const srcCtx = selfieCanvas.getContext('2d');
  const srcImg = srcCtx.getImageData(0, 0, width, height);

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = side;
  cropCanvas.height = side;
  const cropCtx = cropCanvas.getContext('2d');
  cropCtx.fillStyle = '#ffffff';
  cropCtx.fillRect(0, 0, side, side);

  const outImg = cropCtx.getImageData(0, 0, side, side);
  const offsetX = Math.floor((side - boxW) / 2) - minX;
  const offsetY = Math.floor((side - boxH) / 2) - minY;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!useMask || maskData[y * width + x] > 0) {
        const srcIdx = (y * width + x) * 4;
        const dstIdx = ((y + offsetY) * side + (x + offsetX)) * 4;
        outImg.data[dstIdx] = srcImg.data[srcIdx];
        outImg.data[dstIdx + 1] = srcImg.data[srcIdx + 1];
        outImg.data[dstIdx + 2] = srcImg.data[srcIdx + 2];
        outImg.data[dstIdx + 3] = 255;
      }
    }
  }

  cropCtx.putImageData(outImg, 0, 0);
  return cropCanvas;
}

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      return await navigator.wakeLock.request('screen');
    }
  } catch (err) {
    console.debug('WakeLock unavailable:', err);
  }
  return null;
}

async function embedAndSaveGarment(extractor, item) {
  let canvas;
  try {
    canvas = await loadImageAsCanvas(`/file/nobg/${item.fileName}`);
  } catch {
    canvas = await loadImageAsCanvas(`/file/${item.fileName}`);
  }
  const rawImg = await RawImage.fromCanvas(canvas);
  const vec = await embedRawImage(extractor, rawImg);
  const hist = computeColorHistFromCanvas(canvas);
  await saveEmbedding(item.id, item.fileName, vec, hist);
  return { id: item.id, fileName: item.fileName, vector: vec, hist };
}

/**
 * Bulk-index uncached garments inside #selfieIndexDialog with Wake Lock and Stop/Resume.
 * Returns true if all items completed, false if the user stopped early.
 */
async function runBulkIndexWithModal({
  missing,
  cachedEmbeddings,
  statusEl,
  progressEl,
}) {
  if (missing.length === 0) return true;

  const dialog = document.getElementById('selfieIndexDialog');
  const modalStatus = document.getElementById('selfieIndexStatus') || statusEl;
  const modalProgress = document.getElementById('selfieIndexProgress') || progressEl;
  const stopBtn = document.getElementById('selfieIndexStopBtn');
  const closeBtn = document.getElementById('selfieIndexCloseBtn');

  let stopped = false;
  const onStop = () => {
    stopped = true;
    if (stopBtn) stopBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;
    modalStatus.textContent = 'Cancelling...';
  };
  const onCancel = (e) => {
    e.preventDefault();
    onStop();
  };

  if (stopBtn) {
    stopBtn.disabled = false;
    stopBtn.addEventListener('click', onStop);
  }
  if (closeBtn) {
    closeBtn.disabled = false;
    closeBtn.addEventListener('click', onStop);
  }
  dialog?.addEventListener('cancel', onCancel);
  if (dialog && !dialog.open) dialog.showModal();

  let wakeLock = await acquireWakeLock();
  const onVisChange = async () => {
    if (!stopped && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await acquireWakeLock();
    }
  };
  document.addEventListener('visibilitychange', onVisChange);

  try {
    modalProgress.classList.remove('hidden');
    modalProgress.removeAttribute('value');
    modalStatus.textContent = 'Loading FashionSigLIP vision model...';
    const extractor = await getEmbPipeline(modalStatus, modalProgress);
    if (stopped) {
      statusEl.textContent = `Scan cancelled (${missing.length} items left to index).`;
      return false;
    }

    modalProgress.max = missing.length;
    modalProgress.value = 0;

    for (let i = 0; i < missing.length; i++) {
      if (stopped) {
        const left = missing.length - i;
        statusEl.textContent = `Scan cancelled (${left} items left to index).`;
        return false;
      }
      const item = missing[i];
      modalStatus.textContent = `Indexing ${i + 1} / ${missing.length}: ${item.name}`;
      try {
        const rec = await embedAndSaveGarment(extractor, item);
        cachedEmbeddings.set(item.id, rec);
      } catch (err) {
        console.warn(`Failed to index garment ${item.id}:`, err);
      }
      modalProgress.value = i + 1;
    }
    return true;
  } finally {
    document.removeEventListener('visibilitychange', onVisChange);
    stopBtn?.removeEventListener('click', onStop);
    closeBtn?.removeEventListener('click', onStop);
    dialog?.removeEventListener('cancel', onCancel);
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
    if (dialog?.open) dialog.close();
  }
}

/**
 * Incrementally index a single garment photo if the FashionSigLIP model is already cached.
 */
export async function indexSingleGarmentIfReady({ id, fileName }) {
  if (!id || !fileName) return;
  try {
    if (await hasCachedEmbedding(id, fileName)) return;
    if (!(await hasModelCached(EMB_MODEL))) return;
    const noopStatus = { textContent: '' };
    const noopProgress = {
      classList: { remove() {}, add() {} },
      removeAttribute() {},
      max: 100,
      value: 0,
    };
    const extractor = await getEmbPipeline(noopStatus, noopProgress);
    await embedAndSaveGarment(extractor, { id, fileName });
  } catch (err) {
    console.debug('Incremental garment index skipped:', err);
  }
}

/**
 * Initialize inline selfie-to-garment scanning on /outfits/:id.
 */
export function initOutfitSelfieScan({
  outfitId,
  selfieFileName,
  existingGarmentIds = [],
}) {
  const panel = document.getElementById('selfie-match-panel');
  if (!panel) return;

  const scanBtn = document.getElementById('selfie-scan-btn');
  const statusEl = document.getElementById('selfie-scan-status');
  const progressEl = document.getElementById('selfie-scan-progress');
  const resultsForm = document.getElementById('selfie-scan-results');
  const matchesList = document.getElementById('selfie-scan-list');
  const summaryTitle = document.getElementById('selfie-scan-summary');

  const existingSet = new Set(existingGarmentIds.map(Number));

  function syncSubmitButton() {
    const submitBtn = resultsForm.querySelector('button[type="submit"]');
    if (!submitBtn) return;
    const checkedCount = matchesList.querySelectorAll(
      'input[type="checkbox"]:checked:not(.hidden)',
    ).length;
    submitBtn.disabled = checkedCount === 0;
  }

  function renderNewMatches(slots) {
    matchesList.innerHTML = '';
    const newCount = slots.filter(
      (s) => s.candidates[0] && !existingSet.has(s.candidates[0].item.id),
    ).length;
    summaryTitle.textContent =
      newCount > 0
        ? `Found ${newCount} additional item${newCount === 1 ? '' : 's'} in this selfie`
        : `Detected ${slots.length} item${slots.length === 1 ? '' : 's'} (already in outfit)`;

    for (const slot of slots) {
      const row = document.createElement('div');
      row.className = 'py-3 flex flex-col gap-2';

      let selectedMatch = slot.candidates[0];
      const isExisting = (m) => Boolean(m && existingSet.has(m.item.id));

      const topRow = document.createElement('div');
      topRow.className = 'flex items-center gap-3';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'checkbox checkbox-primary checkbox-sm';
      checkbox.checked = !isExisting(selectedMatch);
      if (isExisting(selectedMatch)) checkbox.classList.add('hidden');

      const cropImg = document.createElement('img');
      cropImg.src = slot.cropDataUrl;
      cropImg.alt = slot.label;
      cropImg.className = 'size-14 rounded border border-base-300 object-contain bg-white shrink-0';

      const infoWrap = document.createElement('div');
      infoWrap.className = 'flex-1 min-w-0';

      const slotBadge = document.createElement('div');
      slotBadge.className = 'text-xs font-semibold uppercase tracking-wide text-base-content/60';
      slotBadge.textContent = slot.label;

      const selectedDisplay = document.createElement('div');
      selectedDisplay.className = 'flex items-center gap-2 mt-1';

      const hiddenCat = document.createElement('input');
      hiddenCat.type = 'hidden';
      hiddenCat.name = 'category';

      const hiddenId = document.createElement('input');
      hiddenId.type = 'hidden';
      hiddenId.name = 'garmentId';

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'btn btn-outline btn-success btn-xs shrink-0 hidden';
      confirmBtn.textContent = 'Confirm';
      confirmBtn.addEventListener('click', async () => {
        if (!selectedMatch || !slot.cropVec) return;
        confirmBtn.disabled = true;
        await saveConfirmedSample(
          selectedMatch.item.id,
          slot.cropVec,
          slot.cropHist,
        );
        confirmBtn.textContent = 'Confirmed';
      });

      function updateSelected(match) {
        selectedMatch = match;
        const alreadyInOutfit = isExisting(match);
        checkbox.classList.toggle('hidden', alreadyInOutfit);
        confirmBtn.classList.toggle('hidden', !alreadyInOutfit);
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Confirm';
        if (alreadyInOutfit) checkbox.checked = false;

        if (match && !alreadyInOutfit && checkbox.checked) {
          hiddenCat.value = match.item.category;
          hiddenId.value = String(match.item.id);
          hiddenCat.disabled = false;
          hiddenId.disabled = false;
        } else {
          hiddenCat.disabled = true;
          hiddenId.disabled = true;
        }
        syncSubmitButton();

        const pct = Math.round(match.score * 100);
        const inOutfitBadge = existingSet.has(match.item.id)
          ? '<span class="badge badge-success badge-xs ml-1">In outfit</span>'
          : '';
        const archivedBadge = match.item.archived
          ? `<span class="badge badge-warning badge-xs ml-1">${match.item.archiveReason || 'archived'}</span>`
          : '';
        selectedDisplay.innerHTML = `
          <img src="/file/nobg/${match.item.fileName}" alt="" class="size-10 rounded object-cover border border-base-300 shrink-0" />
          <div class="min-w-0">
            <div class="text-sm font-medium truncate">${match.item.name}${inOutfitBadge}${archivedBadge}</div>
            <div class="text-xs text-base-content/60 truncate">
              ${match.item.brand || 'Unknown brand'} · ${match.item.category} · ${pct}% match
            </div>
          </div>
        `;
      }

      checkbox.addEventListener('change', () => updateSelected(selectedMatch));
      slot._getConfirmedToSave = () =>
        !isExisting(selectedMatch) && checkbox.checked
          ? selectedMatch?.item.id
          : null;

      infoWrap.appendChild(slotBadge);
      infoWrap.appendChild(selectedDisplay);
      topRow.appendChild(checkbox);
      topRow.appendChild(cropImg);
      topRow.appendChild(infoWrap);
      topRow.appendChild(confirmBtn);
      topRow.appendChild(hiddenCat);
      topRow.appendChild(hiddenId);
      row.appendChild(topRow);

      if (slot.candidates.length > 1) {
        const altsWrap = document.createElement('div');
        altsWrap.className = 'flex items-center gap-2 pl-8 overflow-x-auto';
        const altsLabel = document.createElement('span');
        altsLabel.className = 'text-xs text-base-content/50 shrink-0';
        altsLabel.textContent = 'Swap:';
        altsWrap.appendChild(altsLabel);

        for (const cand of slot.candidates) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className =
            'btn btn-ghost btn-xs p-0.5 h-auto min-h-0 border border-base-300 rounded';
          btn.title = `${cand.item.name} (${Math.round(cand.score * 100)}%)`;
          btn.innerHTML = `<img src="/file/nobg/${cand.item.fileName}" alt="${cand.item.name}" class="size-9 rounded object-cover" />`;
          btn.addEventListener('click', () => {
            checkbox.checked = !isExisting(cand);
            updateSelected(cand);
          });
          altsWrap.appendChild(btn);
        }
        row.appendChild(altsWrap);
      }

      updateSelected(selectedMatch);
      matchesList.appendChild(row);
    }

    resultsForm.action = `/outfits/${outfitId}/add-garments`;
    resultsForm.onsubmit = async (e) => {
      e.preventDefault();
      for (const slot of slots) {
        if (slot._getConfirmedToSave) {
          const idToSave = slot._getConfirmedToSave();
          if (idToSave && slot.cropVec) {
            await saveConfirmedSample(idToSave, slot.cropVec, slot.cropHist);
          }
        }
      }
      resultsForm.onsubmit = null;
      resultsForm.submit();
    };
    resultsForm.classList.remove('hidden');
    syncSubmitButton();
  }

  async function runScan() {
    scanBtn.disabled = true;
    resultsForm.classList.add('hidden');
    progressEl.classList.remove('hidden');
    progressEl.removeAttribute('value');
    statusEl.textContent = 'Loading wardrobe index...';

    try {
      const [wardrobeRes, cachedEmbeddings, confirmedSamples] = await Promise.all([
        fetch('/outfits/wardrobe-index'),
        loadAllEmbeddings(),
        loadConfirmedSamples(),
      ]);
      if (!wardrobeRes.ok) {
        throw new Error(`Failed to fetch wardrobe index (HTTP ${wardrobeRes.status})`);
      }
      const { items: wardrobeItems } = await wardrobeRes.json();

      progressEl.removeAttribute('value');
      statusEl.textContent = 'Loading clothing segmentation model...';
      const segmenter = await getSegPipeline(statusEl, progressEl);

      progressEl.removeAttribute('value');
      statusEl.textContent = 'Scanning selfie for garments...';
      const selfieCanvas = await urlToResizedCanvas(`/file/${selfieFileName}`, 768);
      const selfieRaw = await RawImage.fromCanvas(selfieCanvas);
      const segments = await segmenter(selfieRaw);

      const mergedSegments = [];
      let shoeMask = null;
      let shoeW = 0;
      let shoeH = 0;

      for (const seg of segments) {
        if (seg.label === 'Left-shoe' || seg.label === 'Right-shoe') {
          const data = seg.mask.data;
          if (!shoeMask) {
            shoeMask = new Uint8Array(data.length);
            shoeW = seg.mask.width;
            shoeH = seg.mask.height;
          }
          for (let i = 0; i < data.length; i++) {
            if (data[i] > 0) shoeMask[i] = 255;
          }
        } else if (SLOT_CATEGORY_MAP[seg.label]) {
          mergedSegments.push({
            label: seg.label,
            maskData: seg.mask.data,
            width: seg.mask.width,
            height: seg.mask.height,
          });
        }
      }

      if (shoeMask) {
        mergedSegments.push({
          label: 'Shoes',
          maskData: shoeMask,
          width: shoeW,
          height: shoeH,
        });
      }

      const neededCats = new Set();
      for (const seg of mergedSegments) {
        for (const cat of SLOT_CATEGORY_MAP[seg.label] || []) {
          neededCats.add(cat);
        }
      }

      const missing = wardrobeItems.filter((item) => {
        if (neededCats.size > 0 && !neededCats.has(item.category)) return false;
        const cached = cachedEmbeddings.get(item.id);
        return !cached || cached.fileName !== item.fileName;
      });

      if (missing.length > 0) {
        progressEl.classList.add('hidden');
        const completed = await runBulkIndexWithModal({
          missing,
          cachedEmbeddings,
          statusEl,
          progressEl,
        });
        if (!completed) {
          return;
        }
        progressEl.classList.remove('hidden');
        progressEl.removeAttribute('value');
      }

      const extractor = await getEmbPipeline(statusEl, progressEl);

      const newSlots = [];
      for (const seg of mergedSegments) {
        const eroded = erodeMask(seg.maskData, seg.width, seg.height);
        const cropCanvas =
          extractMaskedCrop(selfieCanvas, eroded, seg.width, seg.height, true) ||
          extractMaskedCrop(
            selfieCanvas,
            seg.maskData,
            seg.width,
            seg.height,
            true,
          );
        const bboxCanvas = extractMaskedCrop(
          selfieCanvas,
          seg.maskData,
          seg.width,
          seg.height,
          false,
        );
        if (!cropCanvas || !bboxCanvas) continue;

        statusEl.textContent = `Matching ${seg.label}...`;
        const cropDataUrl = cropCanvas.toDataURL('image/png');
        const cropVec = await embedRawImage(
          extractor,
          await RawImage.fromCanvas(cropCanvas),
        );
        const bboxVec = await embedRawImage(
          extractor,
          await RawImage.fromCanvas(bboxCanvas),
        );
        const cropHist = computeColorHistFromCanvas(cropCanvas);

        const allowedCats = SLOT_CATEGORY_MAP[seg.label] || [];
        const scored = [];

        for (const item of wardrobeItems) {
          if (allowedCats.length > 0 && !allowedCats.includes(item.category)) {
            continue;
          }
          const emb = cachedEmbeddings.get(item.id);
          if (!emb) continue;
          const inOutfitBoost = existingSet.has(item.id) ? 0.08 : 0;
          scored.push({
            item,
            score: scoreItemWithConfirmed(
              item,
              cropVec,
              bboxVec,
              cropHist,
              emb,
              confirmedSamples,
              inOutfitBoost,
            ),
          });
        }

        scored.sort((a, b) => b.score - a.score);
        if (scored.length === 0) continue;

        // Include top 5 plus any existing outfit garments in this category even if outside Top 5
        const top5 = scored.slice(0, 5);
        const top5Ids = new Set(top5.map((c) => c.item.id));
        const extraExisting = scored.filter(
          (c) => existingSet.has(c.item.id) && !top5Ids.has(c.item.id),
        );

        newSlots.push({
          label: seg.label,
          cropDataUrl,
          cropVec,
          cropHist,
          candidates: [...top5, ...extraExisting],
        });
      }

      progressEl.classList.add('hidden');
      if (newSlots.length > 0) {
        statusEl.textContent = '';
        renderNewMatches(newSlots);
      } else {
        statusEl.textContent = 'No additional garments found in this selfie.';
      }
    } catch (err) {
      console.error('Selfie scan failed:', err);
      progressEl.classList.add('hidden');
      statusEl.textContent = `Scan error: ${err.message || err}`;
    } finally {
      scanBtn.disabled = false;
    }
  }

  scanBtn.addEventListener('click', runScan);
}

/**
 * Initialize optional selfie upload + garment suggestions on /outfits/new and /outfits/:id/edit.
 */
export function initBuildOutfitSelfieScan({ outfitId = null } = {}) {
  const photoForm = document.getElementById('photoUploadForm');
  const photoInput = document.getElementById('photoInput');
  const nobgInput = document.getElementById('nobgPhotoInput');
  const maskDialog = document.getElementById('maskEditorDialog');
  const previewWrap = document.getElementById('build-selfie-preview-wrap');
  const previewImg = document.getElementById('build-selfie-preview');
  const scanBtn = document.getElementById('build-selfie-scan-btn');
  const removeBtn = document.getElementById('build-selfie-remove-btn');
  const statusEl = document.getElementById('build-selfie-status');
  const progressEl = document.getElementById('build-selfie-progress');
  const suggestionsCard = document.getElementById('build-selfie-suggestions');
  const suggestionsList = document.getElementById('build-selfie-list');
  const addAllBtn = document.getElementById('build-selfie-add-all');
  const form = document.querySelector('form[action="/outfits"], form[action^="/outfits/"]');
  if (!photoForm || !photoInput || !form) return;

  let pendingPhotoFile = null;
  let pendingNobgFile = null;
  let pendingScanFile = null;
  let pendingCropParam = null;

  function getExistingGarmentIds() {
    const ids = new Set();
    const slotsInput = document.getElementById('flatlay-slots-json');
    if (slotsInput?.value) {
      try {
        const parsed = JSON.parse(slotsInput.value);
        if (Array.isArray(parsed)) {
          for (const s of parsed) {
            const val = Number(s?.garmentId);
            if (Number.isInteger(val) && val > 0) ids.add(val);
          }
        }
      } catch {
        // ignore invalid json
      }
    }
    form.querySelectorAll('input[name="garmentId"]').forEach((input) => {
      const val = Number(input.value);
      if (Number.isInteger(val) && val > 0) ids.add(val);
    });
    return ids;
  }

  function addGarmentToBuilder(item) {
    if (getExistingGarmentIds().has(item.id)) return;
    const flatLayCanvas = document.getElementById('flatlay-canvas');
    if (flatLayCanvas) {
      document.dispatchEvent(
        new CustomEvent('flatlay:add-garment', {
          detail: {
            garmentId: item.id,
            category: item.category,
            name: item.name,
            photo: item.fileName ? `/file/nobg/${item.fileName}` : null,
          },
        }),
      );
      return;
    }
    const rowsList = document.getElementById('outfit-rows-list');
    if (!rowsList || !window.htmx) return;

    const emptyRow = Array.from(rowsList.querySelectorAll('[data-category]')).find(
      (row) => {
        if (row.dataset.category !== item.category) return false;
        const gid = row.querySelector('input[name="garmentId"]')?.value;
        return !gid;
      },
    );

    const url =
      '/outfits/row-fragment?category=' +
      encodeURIComponent(item.category) +
      '&garmentId=' +
      encodeURIComponent(item.id);

    if (emptyRow) {
      window.htmx.ajax('GET', url, { target: emptyRow, swap: 'outerHTML' });
    } else {
      window.htmx.ajax('GET', url, { target: '#outfit-rows-list', swap: 'beforeend' });
    }
  }

  function renderSuggestions(newSlots) {
    suggestionsList.innerHTML = '';
    const activeSlots = [...newSlots];

    for (const slot of newSlots) {
      const row = document.createElement('div');
      row.className = 'py-2 flex items-center gap-3';

      let selected = slot.candidates[0];

      const cropImg = document.createElement('img');
      cropImg.src = slot.cropDataUrl;
      cropImg.alt = slot.label;
      cropImg.className = 'size-12 rounded border border-base-300 object-contain bg-white shrink-0';

      const info = document.createElement('div');
      info.className = 'flex-1 min-w-0';

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn btn-primary btn-xs shrink-0';
      addBtn.textContent = 'Add';

      function updateDisplay(match) {
        selected = match;
        const pct = Math.round(match.score * 100);
        const archivedBadge = match.item.archived
          ? `<span class="badge badge-warning badge-xs ml-1">${match.item.archiveReason || 'archived'}</span>`
          : '';
        info.innerHTML = `
          <div class="text-[11px] font-semibold uppercase text-base-content/60">${slot.label}</div>
          <div class="flex items-center gap-2 mt-0.5">
            <img src="/file/nobg/${match.item.fileName}" alt="" class="size-8 rounded object-cover border border-base-300 shrink-0" />
            <div class="min-w-0">
              <div class="text-xs font-medium truncate">${match.item.name}${archivedBadge}</div>
              <div class="text-[11px] text-base-content/60 truncate">${match.item.category} · ${pct}%</div>
            </div>
          </div>
        `;
      }

      addBtn.addEventListener('click', () => {
        addGarmentToBuilder(selected.item);
        addBtn.textContent = 'Added';
        addBtn.disabled = true;
      });

      row.appendChild(cropImg);
      row.appendChild(info);
      row.appendChild(addBtn);
      updateDisplay(selected);
      suggestionsList.appendChild(row);

      if (slot.candidates.length > 1) {
        const altsWrap = document.createElement('div');
        altsWrap.className = 'flex items-center gap-2 pl-14 pb-1 overflow-x-auto';
        const altsLabel = document.createElement('span');
        altsLabel.className = 'text-[11px] text-base-content/50 shrink-0';
        altsLabel.textContent = 'Swap:';
        altsWrap.appendChild(altsLabel);

        for (const cand of slot.candidates) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-ghost btn-xs p-0.5 h-auto min-h-0 border border-base-300 rounded';
          btn.title = `${cand.item.name} (${Math.round(cand.score * 100)}%)`;
          btn.innerHTML = `<img src="/file/nobg/${cand.item.fileName}" alt="${cand.item.name}" class="size-8 rounded object-cover" />`;
          btn.addEventListener('click', () => {
            updateDisplay(cand);
            addBtn.textContent = 'Add';
            addBtn.disabled = false;
          });
          altsWrap.appendChild(btn);
        }
        suggestionsList.appendChild(altsWrap);
      }
    }

    addAllBtn.onclick = () => {
      suggestionsList.querySelectorAll('button:not(:disabled)').forEach((btn) => btn.click());
    };

    suggestionsCard.classList.remove('hidden');
  }

  async function scanSelectedFile(file) {
    suggestionsCard.classList.add('hidden');
    progressEl.classList.remove('hidden');
    progressEl.removeAttribute('value');
    statusEl.textContent = 'Loading wardrobe index...';

    try {
      const [wardrobeRes, cachedEmbeddings, confirmedSamples] = await Promise.all([
        fetch('/outfits/wardrobe-index'),
        loadAllEmbeddings(),
        loadConfirmedSamples(),
      ]);
      if (!wardrobeRes.ok) {
        throw new Error(`Failed to fetch wardrobe index (HTTP ${wardrobeRes.status})`);
      }
      const { items: wardrobeItems } = await wardrobeRes.json();
      progressEl.removeAttribute('value');
      statusEl.textContent = 'Loading clothing segmentation model...';
      const segmenter = await getSegPipeline(statusEl, progressEl);

      progressEl.removeAttribute('value');
      statusEl.textContent = 'Scanning selfie for garments...';
      const selfieCanvas = await fileToResizedCanvas(file, 768);
      const selfieRaw = await RawImage.fromCanvas(selfieCanvas);
      const segments = await segmenter(selfieRaw);

      const mergedSegments = [];
      let shoeMask = null;
      let shoeW = 0;
      let shoeH = 0;

      for (const seg of segments) {
        if (seg.label === 'Left-shoe' || seg.label === 'Right-shoe') {
          const data = seg.mask.data;
          if (!shoeMask) {
            shoeMask = new Uint8Array(data.length);
            shoeW = seg.mask.width;
            shoeH = seg.mask.height;
          }
          for (let i = 0; i < data.length; i++) {
            if (data[i] > 0) shoeMask[i] = 255;
          }
        } else if (SLOT_CATEGORY_MAP[seg.label]) {
          mergedSegments.push({
            label: seg.label,
            maskData: seg.mask.data,
            width: seg.mask.width,
            height: seg.mask.height,
          });
        }
      }
      if (shoeMask) {
        mergedSegments.push({ label: 'Shoes', maskData: shoeMask, width: shoeW, height: shoeH });
      }

      const neededCats = new Set();
      for (const seg of mergedSegments) {
        for (const cat of SLOT_CATEGORY_MAP[seg.label] || []) {
          neededCats.add(cat);
        }
      }

      const missing = wardrobeItems.filter((item) => {
        if (neededCats.size > 0 && !neededCats.has(item.category)) return false;
        const cached = cachedEmbeddings.get(item.id);
        return !cached || cached.fileName !== item.fileName;
      });

      if (missing.length > 0) {
        progressEl.classList.add('hidden');
        const completed = await runBulkIndexWithModal({
          missing,
          cachedEmbeddings,
          statusEl,
          progressEl,
        });
        if (!completed) {
          return;
        }
        progressEl.classList.remove('hidden');
        progressEl.removeAttribute('value');
      }

      const extractor = await getEmbPipeline(statusEl, progressEl);

      const existingSet = getExistingGarmentIds();
      const newSlots = [];

      for (const seg of mergedSegments) {
        const eroded = erodeMask(seg.maskData, seg.width, seg.height);
        const cropCanvas =
          extractMaskedCrop(selfieCanvas, eroded, seg.width, seg.height, true) ||
          extractMaskedCrop(selfieCanvas, seg.maskData, seg.width, seg.height, true);
        const bboxCanvas = extractMaskedCrop(selfieCanvas, seg.maskData, seg.width, seg.height, false);
        if (!cropCanvas || !bboxCanvas) continue;

        statusEl.textContent = `Matching ${seg.label}...`;
        const cropDataUrl = cropCanvas.toDataURL('image/png');
        const cropVec = await embedRawImage(extractor, await RawImage.fromCanvas(cropCanvas));
        const bboxVec = await embedRawImage(extractor, await RawImage.fromCanvas(bboxCanvas));
        const cropHist = computeColorHistFromCanvas(cropCanvas);

        const allowedCats = SLOT_CATEGORY_MAP[seg.label] || [];
        const scored = [];
        for (const item of wardrobeItems) {
          if (allowedCats.length > 0 && !allowedCats.includes(item.category)) continue;
          const emb = cachedEmbeddings.get(item.id);
          if (!emb) continue;
          scored.push({
            item,
            score: scoreItemWithConfirmed(
              item,
              cropVec,
              bboxVec,
              cropHist,
              emb,
              confirmedSamples,
            ),
          });
        }

        scored.sort((a, b) => b.score - a.score);
        if (scored.length === 0) continue;
        if (existingSet.has(scored[0].item.id)) continue;

        const nonExisting = scored.filter((c) => !existingSet.has(c.item.id));
        if (nonExisting.length === 0) continue;

        newSlots.push({
          label: seg.label,
          cropDataUrl,
          candidates: nonExisting.slice(0, 5),
        });
      }

      progressEl.classList.add('hidden');
      if (newSlots.length > 0) {
        statusEl.textContent = `Found ${newSlots.length} item${newSlots.length === 1 ? '' : 's'} in selfie.`;
        renderSuggestions(newSlots);
      } else {
        statusEl.textContent = 'No additional garments found in this selfie.';
      }
    } catch (err) {
      console.error('Build outfit selfie scan failed:', err);
      progressEl.classList.add('hidden');
      statusEl.textContent = `Scan error: ${err.message || err}`;
    }
  }

  function handleLocalSelfie(photoFile, nobgFile, cropParam = null) {
    const previewFile = nobgFile || photoFile;
    const scanFile = photoFile || nobgFile;
    if (!scanFile) return;
    pendingPhotoFile = photoFile || scanFile;
    pendingNobgFile = nobgFile || null;
    pendingScanFile = scanFile;
    pendingCropParam = cropParam || null;
    form.setAttribute('hx-boost', 'false');
    previewImg.src = URL.createObjectURL(previewFile);
    previewWrap.classList.remove('hidden');
    removeBtn?.classList.remove('hidden');
    suggestionsCard.classList.add('hidden');
    statusEl.textContent = '';
    if (maskDialog?.open) maskDialog.close();
  }

  scanBtn?.addEventListener('click', () => {
    if (!pendingScanFile) return;
    scanBtn.disabled = true;
    scanSelectedFile(pendingScanFile).finally(() => {
      scanBtn.disabled = false;
    });
  });

  removeBtn?.addEventListener('click', () => {
    pendingPhotoFile = null;
    pendingNobgFile = null;
    pendingScanFile = null;
    pendingCropParam = null;
    photoInput.value = '';
    if (nobgInput) nobgInput.value = '';
    previewImg.src = '';
    previewWrap.classList.add('hidden');
    removeBtn.classList.add('hidden');
    suggestionsCard.classList.add('hidden');
    statusEl.textContent = '';
  });

  photoForm.addEventListener('local-selfie-submit', (e) => {
    handleLocalSelfie(
      e.detail?.photoFile || photoInput.files?.[0],
      e.detail?.nobgFile || nobgInput?.files?.[0],
      e.detail?.cropParam || null,
    );
  });

  photoForm.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      handleLocalSelfie(photoInput.files?.[0], nobgInput?.files?.[0]);
    },
    true,
  );

  // Also upload the selected selfie (and nobg mask) when saving the outfit
  form.addEventListener(
    'submit',
    async (e) => {
      if (!pendingPhotoFile) return;
      e.preventDefault();
      e.stopImmediatePropagation();

    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    statusEl.textContent = 'Saving outfit and attaching selfie...';

    try {
      const params = new URLSearchParams();
      for (const [k, v] of new FormData(form).entries()) {
        params.append(k, String(v));
      }
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params,
        redirect: 'follow',
      });
      const match = res.url.match(/\/outfits\/(\d+)/);
      const targetOutfitId = outfitId || (match ? match[1] : null);

      if (targetOutfitId) {
        const selfieFd = new FormData();
        selfieFd.append('photo', pendingPhotoFile, pendingPhotoFile.name || 'selfie.jpg');
        if (pendingNobgFile) {
          selfieFd.append('nobgPhoto', pendingNobgFile, pendingNobgFile.name || 'selfie.webp');
        }
        const selfieUrl = pendingCropParam
          ? `/outfits/${targetOutfitId}/selfie?crop=${encodeURIComponent(pendingCropParam)}`
          : `/outfits/${targetOutfitId}/selfie`;
        await fetch(selfieUrl, {
          method: 'POST',
          body: selfieFd,
        });
      }
      window.location.href = res.url || (targetOutfitId ? `/outfits/${targetOutfitId}` : '/outfits');
    } catch (err) {
      console.error('Failed to save outfit with selfie:', err);
      if (submitBtn) submitBtn.disabled = false;
      statusEl.textContent = `Save error: ${err.message || err}`;
    }
  },
  true,
  );
}
