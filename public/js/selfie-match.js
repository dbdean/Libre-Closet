import {
  pipeline,
  env,
  RawImage,
} from '/modules/transformers/transformers.web.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = '/modules/onnxruntime-web/dist/';
env.backends.onnx.wasm.proxy = false;

const SEG_MODEL = 'Xenova/segformer_b2_clothes';
const EMB_MODEL = 'Xenova/dinov2-small';
const DB_NAME = 'libre-closet-selfie-match';
const STORE_NAME = 'embeddings';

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

const wardrobeItems = JSON.parse(
  document.getElementById('wardrobe-data')?.textContent || '[]',
);

const indexStatusEl = document.getElementById('index-status');
const indexBtn = document.getElementById('index-btn');
const clearIndexBtn = document.getElementById('clear-index-btn');
const indexProgress = document.getElementById('index-progress');
const selfieInput = document.getElementById('selfie-input');
const selfiePreviewWrap = document.getElementById('selfie-preview-wrap');
const selfiePreview = document.getElementById('selfie-preview');
const analyzeBtn = document.getElementById('analyze-btn');
const matchStatusEl = document.getElementById('match-status');
const matchProgress = document.getElementById('match-progress');
const includeArchivedEl = document.getElementById('include-archived');
const outfitForm = document.getElementById('outfit-form');
const matchesList = document.getElementById('matches-list');

let segPipelinePromise = null;
let embPipelinePromise = null;
let cachedEmbeddings = new Map(); // garmentId -> { id, fileName, vector: Float32Array }
let currentSelfieFile = null;

// --- IndexedDB Helpers ---
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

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
        });
      }
      resolve(map);
    };
    req.onerror = () => reject(req.error);
  });
}

async function saveEmbedding(id, fileName, vector) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      id,
      fileName,
      vector: Array.from(vector),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearAllEmbeddings() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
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
      progressEl.removeAttribute('value'); // indeterminate while starting
      statusEl.textContent = `Preparing ${label} (${info.file || 'model'})...`;
    } else if (info.status === 'ready') {
      statusEl.textContent = `${label} ready.`;
    }
  };
}

async function createPipelineWithFallback(task, model, progressCallback) {
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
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

function getSegPipeline(statusEl = matchStatusEl, progressEl = matchProgress) {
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

function getEmbPipeline(statusEl = indexStatusEl, progressEl = indexProgress) {
  if (!embPipelinePromise) {
    embPipelinePromise = createPipelineWithFallback(
      'image-feature-extraction',
      EMB_MODEL,
      makeProgressCallback(statusEl, progressEl, 'DINOv2 vision model'),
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

async function loadImageAsDataUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const bitmap = await createImageBitmap(blob);
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  // White background so transparent nobg PNG/WebP matches masked selfie crops
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  const scale = Math.min(size / bitmap.width, size / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
  bitmap.close();
  return canvas.toDataURL('image/png');
}

async function resizeSelfieToCanvas(file, maxDim = 768) {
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

/**
 * Extract a square white-background crop containing only the masked garment pixels.
 */
function extractMaskedCrop(selfieCanvas, maskData, width, height) {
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

  // Skip tiny noise regions (< 0.4% of image)
  if (count < width * height * 0.004 || maxX < minX) return null;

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
      if (maskData[y * width + x] > 0) {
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

// --- Indexing ---
function getMissingItems() {
  return wardrobeItems.filter((item) => {
    const cached = cachedEmbeddings.get(item.id);
    return !cached || cached.fileName !== item.fileName;
  });
}

function updateIndexUI() {
  const missing = getMissingItems();
  const indexedCount = wardrobeItems.length - missing.length;
  indexStatusEl.textContent = `${indexedCount} / ${wardrobeItems.length} garments indexed in browser cache.`;
  indexBtn.disabled = missing.length === 0;
  indexBtn.textContent =
    missing.length > 0 ? `Index Remaining (${missing.length})` : 'All Indexed';
  clearIndexBtn.classList.toggle('hidden', indexedCount === 0);
}

async function runIndexing() {
  const missing = getMissingItems();
  if (missing.length === 0) return;

  indexBtn.disabled = true;
  indexProgress.classList.remove('hidden');
  indexProgress.removeAttribute('value');
  indexStatusEl.textContent = 'Loading DINOv2 embedding model...';

  try {
    const extractor = await getEmbPipeline(indexStatusEl, indexProgress);
    indexProgress.max = missing.length;
    indexProgress.value = 0;

    for (let i = 0; i < missing.length; i++) {
      const item = missing[i];
      indexStatusEl.textContent = `Indexing ${i + 1} / ${missing.length}: ${item.name}`;
      try {
        let dataUrl;
        try {
          dataUrl = await loadImageAsDataUrl(`/file/nobg/${item.fileName}`);
        } catch {
          dataUrl = await loadImageAsDataUrl(`/file/${item.fileName}`);
        }
        const rawImg = await RawImage.fromURL(dataUrl);
        const vec = await embedRawImage(extractor, rawImg);
        cachedEmbeddings.set(item.id, {
          id: item.id,
          fileName: item.fileName,
          vector: vec,
        });
        await saveEmbedding(item.id, item.fileName, vec);
      } catch (err) {
        console.warn(`Failed to index garment ${item.id}:`, err);
      }
      indexProgress.value = i + 1;
    }

    indexProgress.classList.add('hidden');
    updateIndexUI();
  } catch (err) {
    console.error('Indexing failed:', err);
    indexProgress.classList.add('hidden');
    indexStatusEl.textContent = `Error loading model: ${err.message || err}`;
    indexBtn.disabled = false;
  }
}

// --- Selfie Matching ---
function renderMatches(slots) {
  matchesList.innerHTML = '';

  if (slots.length === 0) {
    matchesList.innerHTML =
      '<p class="text-sm text-base-content/60 py-4">No garments detected in this photo. Try a clearer full-body shot.</p>';
    outfitForm.classList.remove('hidden');
    return;
  }

  for (const slot of slots) {
    const row = document.createElement('div');
    row.className = 'py-3 flex flex-col gap-3';

    let selectedMatch = slot.candidates[0] || null;

    const topHtml = document.createElement('div');
    topHtml.className = 'flex items-center gap-3';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'checkbox checkbox-primary checkbox-sm';
    checkbox.checked = Boolean(selectedMatch);

    const cropImg = document.createElement('img');
    cropImg.src = slot.cropDataUrl;
    cropImg.alt = slot.label;
    cropImg.className = 'size-16 rounded border border-base-300 object-contain bg-white shrink-0';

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

    function updateSelected(match) {
      selectedMatch = match;
      if (match && checkbox.checked) {
        hiddenCat.value = match.item.category;
        hiddenId.value = String(match.item.id);
        hiddenCat.disabled = false;
        hiddenId.disabled = false;
      } else {
        hiddenCat.disabled = true;
        hiddenId.disabled = true;
      }

      if (!match) {
        selectedDisplay.innerHTML =
          '<span class="text-xs text-base-content/50">No matching wardrobe item found</span>';
        return;
      }

      const pct = Math.round(match.score * 100);
      const archivedBadge = match.item.archived
        ? `<span class="badge badge-warning badge-xs ml-1">${match.item.archiveReason || 'archived'}</span>`
        : '';
      selectedDisplay.innerHTML = `
        <img src="/file/nobg/${match.item.fileName}" alt="" class="size-12 rounded object-cover border border-base-300 shrink-0" />
        <div class="min-w-0">
          <div class="text-sm font-medium truncate">${match.item.name}${archivedBadge}</div>
          <div class="text-xs text-base-content/60 truncate">
            ${match.item.brand || 'Unknown brand'} · ${match.item.category} · ${pct}% match
          </div>
        </div>
      `;
    }

    checkbox.addEventListener('change', () => updateSelected(selectedMatch));

    infoWrap.appendChild(slotBadge);
    infoWrap.appendChild(selectedDisplay);
    topHtml.appendChild(checkbox);
    topHtml.appendChild(cropImg);
    topHtml.appendChild(infoWrap);
    topHtml.appendChild(hiddenCat);
    topHtml.appendChild(hiddenId);
    row.appendChild(topHtml);

    if (slot.candidates.length > 1) {
      const altsWrap = document.createElement('div');
      altsWrap.className = 'flex items-center gap-2 pl-8 overflow-x-auto';
      const altsLabel = document.createElement('span');
      altsLabel.className = 'text-xs text-base-content/50 shrink-0';
      altsLabel.textContent = 'Alternatives:';
      altsWrap.appendChild(altsLabel);

      for (const cand of slot.candidates) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className =
          'btn btn-ghost btn-xs p-0.5 h-auto min-h-0 border border-base-300 rounded tooltip';
        btn.title = `${cand.item.name} (${Math.round(cand.score * 100)}%)`;
        btn.innerHTML = `<img src="/file/nobg/${cand.item.fileName}" alt="${cand.item.name}" class="size-10 rounded object-cover" />`;
        btn.addEventListener('click', () => {
          checkbox.checked = true;
          updateSelected(cand);
        });
        altsWrap.appendChild(btn);
      }
      row.appendChild(altsWrap);
    }

    updateSelected(selectedMatch);
    matchesList.appendChild(row);
  }

  outfitForm.classList.remove('hidden');
}

async function analyzeSelfie() {
  if (!currentSelfieFile) return;

  analyzeBtn.disabled = true;
  matchProgress.classList.remove('hidden');
  matchProgress.removeAttribute('value');

  try {
    if (getMissingItems().length > 0) {
      matchStatusEl.textContent = 'Indexing uncached wardrobe items first...';
      await runIndexing();
    }

    matchStatusEl.textContent = 'Loading clothing segmentation model...';
    const segmenter = await getSegPipeline(matchStatusEl, matchProgress);
    const extractor = await getEmbPipeline(matchStatusEl, matchProgress);

    matchProgress.removeAttribute('value');
    matchStatusEl.textContent = 'Detecting garments in selfie...';
    const selfieCanvas = await resizeSelfieToCanvas(currentSelfieFile, 768);
    const selfieRaw = await RawImage.fromCanvas(selfieCanvas);
    const segments = await segmenter(selfieRaw);

    // Merge Left-shoe and Right-shoe into one Shoes mask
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

    const includeArchived = includeArchivedEl.checked;
    const results = [];

    for (const seg of mergedSegments) {
      const cropCanvas = extractMaskedCrop(
        selfieCanvas,
        seg.maskData,
        seg.width,
        seg.height,
      );
      if (!cropCanvas) continue;

      matchStatusEl.textContent = `Matching ${seg.label}...`;
      const cropDataUrl = cropCanvas.toDataURL('image/png');
      const cropRaw = await RawImage.fromCanvas(cropCanvas);
      const cropVec = await embedRawImage(extractor, cropRaw);

      const allowedCats = SLOT_CATEGORY_MAP[seg.label] || [];
      const scored = [];

      for (const item of wardrobeItems) {
        if (!includeArchived && item.archived) continue;
        if (allowedCats.length > 0 && !allowedCats.includes(item.category)) {
          continue;
        }
        const emb = cachedEmbeddings.get(item.id);
        if (!emb) continue;
        scored.push({
          item,
          score: cosineSimilarity(cropVec, emb.vector),
        });
      }

      scored.sort((a, b) => b.score - a.score);
      results.push({
        label: seg.label,
        cropDataUrl,
        candidates: scored.slice(0, 5),
      });
    }

    renderMatches(results);
    matchStatusEl.textContent = `Done! Found ${results.length} garment slot(s).`;
  } catch (err) {
    console.error('Selfie match failed:', err);
    matchStatusEl.textContent = `Error: ${err.message || err}`;
  } finally {
    matchProgress.classList.add('hidden');
    analyzeBtn.disabled = false;
  }
}

// --- Init & Event Listeners ---
indexBtn.addEventListener('click', runIndexing);
clearIndexBtn.addEventListener('click', async () => {
  await clearAllEmbeddings();
  cachedEmbeddings = new Map();
  updateIndexUI();
});

selfieInput.addEventListener('change', () => {
  const file = selfieInput.files?.[0];
  if (!file) return;
  currentSelfieFile = file;
  selfiePreview.src = URL.createObjectURL(file);
  selfiePreviewWrap.classList.remove('hidden');
  outfitForm.classList.add('hidden');
  matchStatusEl.textContent = '';
});

analyzeBtn.addEventListener('click', analyzeSelfie);

loadAllEmbeddings()
  .then((map) => {
    cachedEmbeddings = map;
    updateIndexUI();
  })
  .catch((err) => {
    console.error('Failed to load IndexedDB cache:', err);
    indexStatusEl.textContent = 'IndexedDB unavailable in this browser.';
  });
