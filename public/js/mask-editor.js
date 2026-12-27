let activeSessionCancel = null;

/**
 * Opens the mask editor dialog for manual background cleanup and square cropping.
 * @param {File} originalFile - The original (un-processed) image file.
 * @param {Blob} nobgBlob - The full uncropped background-removed (or initial unmasked) blob.
 * @param {{ x: number, y: number, size: number } | null} [initialCrop] - Optional normalized crop.
 * @param {((blob: Blob) => Promise<Blob>) | null} [onAutoRemoveBg] - Optional background removal callback.
 * @param {{ autoMaskPromise?: Promise<Blob> | null, onAutoMaskSettled?: (() => void) | null }} [options]
 * @returns {Promise<Blob | null>} Resolves with the full uncropped edited blob (with optional .cropRect), or null if cancelled/closed.
 */
export function openMaskEditor(
  originalFile,
  nobgBlob,
  initialCrop = null,
  onAutoRemoveBg = null,
  options = {},
) {
  if (activeSessionCancel) {
    activeSessionCancel({ keepOpen: true });
  }

  return new Promise((resolve) => {
    const { autoMaskPromise = null, onAutoMaskSettled = null } = options;
    let cancelled = false;
    let latestNobgBlob = nobgBlob;

    const dialog = document.getElementById('maskEditorDialog');
    const section = document.getElementById('maskEditorSection');
    if (section?.classList.contains('hidden')) section.classList.remove('hidden');
    const canvas = document.getElementById('maskEditorCanvas');
    const ctx = canvas.getContext('2d');
    const overlay = document.getElementById('maskCropOverlay');
    const overlayCtx = overlay ? overlay.getContext('2d') : null;
    const loupe = document.getElementById('maskTouchLoupe');
    const loupeCtx = loupe ? loupe.getContext('2d') : null;

    // Full-resolution off-screen canvases (always uncropped).
    const fullNobgCanvas = new OffscreenCanvas(1, 1);
    const fullNobgCtx = fullNobgCanvas.getContext('2d');
    const fullOrigCanvas = new OffscreenCanvas(1, 1);
    const fullOrigCtx = fullOrigCanvas.getContext('2d');

    let brushMode = 'erase'; // 'erase' | 'restore' | 'crop'
    let brushRadius = 20;
    let painting = false;
    let imgWidth = 0;
    let imgHeight = 0;

    let appliedCrop = null; // { x, y, size } in full-image pixels
    let cropRect = null; // { x, y, size } active box in crop mode
    let cropAction = null; // 'draw' | 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'
    let cropStart = null;
    let cropAnchor = null;
    let moveOffset = null;

    const eraseBtn = document.getElementById('maskBrushErase');
    const restoreBtn = document.getElementById('maskBrushRestore');
    const cropBtn = document.getElementById('maskBrushCrop');
    const sizeWrap = document.getElementById('maskBrushSizeWrap');
    const sizeInput = document.getElementById('maskBrushSize');
    const sizeValueEl = document.getElementById('maskBrushSizeValue');
    const sizePreview = document.getElementById('maskBrushSizePreview');
    const sizePreviewRing = document.getElementById('maskBrushSizePreviewRing');
    const sizePreviewValue = document.getElementById('maskBrushSizePreviewValue');
    const scrollWrap = document.getElementById('maskScrollWrap');
    const canvasWrap = document.getElementById('maskCanvasWrap');
    const zoomOutBtn = document.getElementById('maskZoomOut');
    const zoomResetBtn = document.getElementById('maskZoomReset');
    const zoomInBtn = document.getElementById('maskZoomIn');
    const undoBtn = document.getElementById('maskUndo');
    const autoBgBtn = document.getElementById('maskAutoBgBtn');
    const cropControls = document.getElementById('maskCropControls');
    const autoCropBtn = document.getElementById('maskCropAuto');
    const applyCropBtn = document.getElementById('maskCropApply');
    const clearCropBtn = document.getElementById('maskCropClear');

    let zoomLevel = 1;
    let panning = false;
    let panStart = null;
    let pinchState = null;
    let lastPaintPos = null;
    let pendingTouchStroke = null;
    let sizePreviewTimer = null;
    const undoStack = [];
    const MAX_HISTORY = 40;
    const BRUSH_COALESCE_MS = 1500;
    let lastBrushEndTime = 0;
    let lastBrushMode = null;

    const updateHistoryBtns = () => {
      if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    };

    const pushHistory = (isBrush = false) => {
      if (!imgWidth || !imgHeight) return;
      const now = Date.now();
      if (
        isBrush &&
        undoStack.length > 0 &&
        lastBrushMode === brushMode &&
        now - lastBrushEndTime <= BRUSH_COALESCE_MS
      ) {
        return;
      }
      undoStack.push({
        imageData: fullNobgCtx.getImageData(0, 0, imgWidth, imgHeight),
        appliedCrop: appliedCrop ? { ...appliedCrop } : null,
      });
      if (undoStack.length > MAX_HISTORY) undoStack.shift();
      updateHistoryBtns();
    };

    const restoreSnapshot = (snap) => {
      if (!snap) return;
      fullNobgCtx.putImageData(snap.imageData, 0, 0);
      appliedCrop = snap.appliedCrop ? { ...snap.appliedCrop } : null;
      cropRect = appliedCrop ? { ...appliedCrop } : null;
      syncCanvasView();
    };

    const doUndo = () => {
      if (undoStack.length === 0) return;
      restoreSnapshot(undoStack.pop());
      updateHistoryBtns();
    };

    const showBrushSizePreview = (autoHideMs = 0) => {
      if (!sizePreview || !sizePreviewRing || brushMode === 'crop') return;
      if (sizePreviewTimer) {
        clearTimeout(sizePreviewTimer);
        sizePreviewTimer = null;
      }
      const diameter = Math.max(8, brushRadius * 2);
      sizePreviewRing.style.width = `${diameter}px`;
      sizePreviewRing.style.height = `${diameter}px`;
      sizePreviewRing.style.borderColor = brushMode === 'restore' ? '#22c55e' : '#ef4444';
      if (sizePreviewValue) sizePreviewValue.textContent = String(brushRadius);
      sizePreview.classList.remove('hidden');
      if (autoHideMs > 0) {
        sizePreviewTimer = setTimeout(() => {
          sizePreview.classList.add('hidden');
          sizePreviewTimer = null;
        }, autoHideMs);
      }
    };

    const hideBrushSizePreview = () => {
      if (sizePreviewTimer) {
        clearTimeout(sizePreviewTimer);
        sizePreviewTimer = null;
      }
      sizePreview?.classList.add('hidden');
    };

    const applyZoom = (z, anchorClientX, anchorClientY) => {
      const nextZoom = Math.max(1, Math.min(5, z));
      if (nextZoom === zoomLevel && anchorClientX === undefined) return;

      let fx = 0.5;
      let fy = 0.5;
      let vpX = 0;
      let vpY = 0;
      if (scrollWrap && canvasWrap && canvasWrap.offsetWidth > 0 && canvasWrap.offsetHeight > 0) {
        const swRect = scrollWrap.getBoundingClientRect();
        vpX = anchorClientX !== undefined ? anchorClientX - swRect.left : swRect.width / 2;
        vpY = anchorClientY !== undefined ? anchorClientY - swRect.top : swRect.height / 2;
        fx = (scrollWrap.scrollLeft + vpX) / canvasWrap.offsetWidth;
        fy = (scrollWrap.scrollTop + vpY) / canvasWrap.offsetHeight;
      }

      zoomLevel = nextZoom;
      if (canvasWrap) {
        canvasWrap.style.width = `${(zoomLevel * 100).toFixed(2)}%`;
      }
      if (zoomResetBtn) {
        zoomResetBtn.textContent = `${Math.round(zoomLevel * 100)}%`;
      }
      if (scrollWrap && canvasWrap) {
        scrollWrap.scrollLeft = Math.max(0, fx * canvasWrap.offsetWidth - vpX);
        scrollWrap.scrollTop = Math.max(0, fy * canvasWrap.offsetHeight - vpY);
      }
    };

    const drawCropOverlay = () => {
      if (!overlay || !overlayCtx) return;
      overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      const hasBox = brushMode === 'crop' && cropRect && cropRect.size >= 4;
      if (applyCropBtn) {
        applyCropBtn.classList.toggle('hidden', !hasBox);
        if (hasBox && imgWidth > 0 && imgHeight > 0) {
          const rightPct = ((cropRect.x + cropRect.size) / imgWidth) * 100;
          const bottomPct = ((cropRect.y + cropRect.size) / imgHeight) * 100;
          applyCropBtn.style.left = `calc(${rightPct.toFixed(2)}% - 6px)`;
          applyCropBtn.style.top = `calc(${bottomPct.toFixed(2)}% - 6px)`;
          applyCropBtn.style.transform = 'translate(-100%, -100%)';
        }
      }
      clearCropBtn?.classList.toggle('hidden', !(brushMode === 'crop' && (cropRect || appliedCrop)));
      if (!hasBox) return;

      const { x, y, size } = cropRect;
      overlayCtx.save();
      overlayCtx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      overlayCtx.fillRect(0, 0, overlay.width, overlay.height);
      overlayCtx.clearRect(x, y, size, size);

      overlayCtx.strokeStyle = '#ffffff';
      overlayCtx.lineWidth = Math.max(2, overlay.width / 300);
      overlayCtx.strokeRect(x, y, size, size);

      // Edge/corner handles
      const hs = Math.max(6, overlay.width / 90);
      overlayCtx.fillStyle = '#ffffff';
      const handlePts = [
        [x, y],
        [x + size / 2, y],
        [x + size, y],
        [x, y + size / 2],
        [x + size, y + size / 2],
        [x, y + size],
        [x + size / 2, y + size],
        [x + size, y + size],
      ];
      for (const [hx, hy] of handlePts) {
        overlayCtx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
      }

      overlayCtx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      overlayCtx.lineWidth = Math.max(1, overlay.width / 600);
      for (let i = 1; i <= 2; i++) {
        const offset = (size * i) / 3;
        overlayCtx.beginPath();
        overlayCtx.moveTo(x + offset, y);
        overlayCtx.lineTo(x + offset, y + size);
        overlayCtx.moveTo(x, y + offset);
        overlayCtx.lineTo(x + size, y + offset);
        overlayCtx.stroke();
      }
      overlayCtx.restore();
    };

    const computeAutoCropRect = (bounds = null) => {
      if (!imgWidth || !imgHeight) return null;
      const bx = bounds ? Math.max(0, Math.floor(bounds.x)) : 0;
      const by = bounds ? Math.max(0, Math.floor(bounds.y)) : 0;
      const bxEnd = bounds ? Math.min(imgWidth, Math.ceil(bounds.x + bounds.size)) : imgWidth;
      const byEnd = bounds ? Math.min(imgHeight, Math.ceil(bounds.y + bounds.size)) : imgHeight;

      const { data } = fullNobgCtx.getImageData(0, 0, imgWidth, imgHeight);
      let minX = bxEnd;
      let minY = byEnd;
      let maxX = -1;
      let maxY = -1;
      for (let y = by; y < byEnd; y++) {
        const rowOff = y * imgWidth * 4;
        for (let x = bx; x < bxEnd; x++) {
          if (data[rowOff + x * 4 + 3] > 10) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return bounds ? { ...bounds } : null;
      const fgW = maxX - minX + 1;
      const fgH = maxY - minY + 1;
      const maxDim = Math.max(fgW, fgH);
      const pad = Math.round(maxDim * 0.05);
      const maxAllowed = bounds ? Math.min(imgWidth, imgHeight, bounds.size) : Math.min(imgWidth, imgHeight);
      const side = Math.max(24, Math.min(maxAllowed, maxDim + pad * 2));
      const cx = minX + fgW / 2;
      const cy = minY + fgH / 2;
      const x = Math.max(0, Math.min(imgWidth - side, Math.round(cx - side / 2)));
      const y = Math.max(0, Math.min(imgHeight - side, Math.round(cy - side / 2)));
      return { x, y, size: side };
    };

    const syncCanvasView = () => {
      if (!imgWidth || !imgHeight) return;
      if (brushMode === 'crop') {
        canvas.width = imgWidth;
        canvas.height = imgHeight;
        ctx.clearRect(0, 0, imgWidth, imgHeight);
        ctx.drawImage(fullNobgCanvas, 0, 0);
        if (overlay) {
          overlay.width = imgWidth;
          overlay.height = imgHeight;
        }
        if (!cropRect) {
          cropRect = computeAutoCropRect(appliedCrop);
        }
        drawCropOverlay();
      } else {
        const view = appliedCrop ?? { x: 0, y: 0, size: imgWidth };
        const viewW = appliedCrop ? appliedCrop.size : imgWidth;
        const viewH = appliedCrop ? appliedCrop.size : imgHeight;
        canvas.width = viewW;
        canvas.height = viewH;
        ctx.clearRect(0, 0, viewW, viewH);
        ctx.drawImage(
          fullNobgCanvas,
          view.x,
          view.y,
          viewW,
          viewH,
          0,
          0,
          viewW,
          viewH,
        );
        if (overlay && overlayCtx) {
          overlay.width = viewW;
          overlay.height = viewH;
          overlayCtx.clearRect(0, 0, viewW, viewH);
        }
        applyCropBtn?.classList.add('hidden');
        clearCropBtn?.classList.add('hidden');
      }
    };

    // --- Load both images asynchronously off the main thread ---
    let resolveBothReady;
    const bothReadyPromise = new Promise((r) => {
      resolveBothReady = r;
    });

    (async () => {
      try {
        const sameBlob = nobgBlob === originalFile;
        const [origBitmap, nobgBitmap] = await Promise.all([
          createImageBitmap(originalFile),
          sameBlob ? Promise.resolve(null) : createImageBitmap(nobgBlob),
        ]);
        if (cancelled) {
          origBitmap.close();
          nobgBitmap?.close();
          resolveBothReady();
          return;
        }
        const activeNobg = nobgBitmap || origBitmap;
        imgWidth = activeNobg.width;
        imgHeight = activeNobg.height;

        fullNobgCanvas.width = imgWidth;
        fullNobgCanvas.height = imgHeight;
        fullNobgCtx.clearRect(0, 0, imgWidth, imgHeight);
        fullNobgCtx.drawImage(activeNobg, 0, 0);

        fullOrigCanvas.width = imgWidth;
        fullOrigCanvas.height = imgHeight;
        fullOrigCtx.clearRect(0, 0, imgWidth, imgHeight);
        fullOrigCtx.drawImage(origBitmap, 0, 0, imgWidth, imgHeight);

        origBitmap.close();
        nobgBitmap?.close();

        if (
          initialCrop &&
          Number.isFinite(initialCrop.x) &&
          Number.isFinite(initialCrop.y) &&
          Number.isFinite(initialCrop.size) &&
          initialCrop.size > 0
        ) {
          const size = Math.max(16, Math.round(initialCrop.size * Math.min(imgWidth, imgHeight)));
          const x = Math.max(0, Math.min(imgWidth - size, Math.round(initialCrop.x * imgWidth)));
          const y = Math.max(0, Math.min(imgHeight - size, Math.round(initialCrop.y * imgHeight)));
          appliedCrop = { x, y, size };
          cropRect = { x, y, size };
        } else if (!sameBlob) {
          const autoCrop = computeAutoCropRect();
          if (autoCrop && autoCrop.size >= 16) {
            appliedCrop = autoCrop;
            cropRect = { ...autoCrop };
          }
        }

        syncCanvasView();
        resolveBothReady();
      } catch (err) {
        console.warn('[mask-editor] Failed to decode images:', err);
        resolveBothReady();
      }
    })();

    // --- Coordinate & interaction helpers ---
    const toCanvasPos = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
        r: brushRadius * scaleX,
      };
    };

    const hitTestCrop = (x, y) => {
      if (!cropRect || cropRect.size < 8) return null;
      const rect = canvas.getBoundingClientRect();
      const tol = Math.max(12, 16 * (canvas.width / Math.max(1, rect.width)));
      const { x: rx, y: ry, size: rs } = cropRect;
      const rRight = rx + rs;
      const rBottom = ry + rs;

      const nearLeft = Math.abs(x - rx) <= tol && y >= ry - tol && y <= rBottom + tol;
      const nearRight = Math.abs(x - rRight) <= tol && y >= ry - tol && y <= rBottom + tol;
      const nearTop = Math.abs(y - ry) <= tol && x >= rx - tol && x <= rRight + tol;
      const nearBottom = Math.abs(y - rBottom) <= tol && x >= rx - tol && x <= rRight + tol;

      if (nearTop && nearLeft) return 'nw';
      if (nearTop && nearRight) return 'ne';
      if (nearBottom && nearLeft) return 'sw';
      if (nearBottom && nearRight) return 'se';
      if (nearTop) return 'n';
      if (nearBottom) return 's';
      if (nearLeft) return 'w';
      if (nearRight) return 'e';
      if (x > rx && x < rRight && y > ry && y < rBottom) return 'move';
      return null;
    };

    const cursorForHit = (hit) => {
      if (hit === 'nw' || hit === 'se') return 'nwse-resize';
      if (hit === 'ne' || hit === 'sw') return 'nesw-resize';
      if (hit === 'n' || hit === 's') return 'ns-resize';
      if (hit === 'e' || hit === 'w') return 'ew-resize';
      if (hit === 'move') return 'move';
      return 'crosshair';
    };

    const resizeCropSquare = (action, cx, cy) => {
      const minSize = 24;
      const { x: ax, y: ay, size: as } = cropAnchor;
      const aRight = ax + as;
      const aBottom = ay + as;
      let side;
      let x = ax;
      let y = ay;

      if (action === 'e') {
        side = Math.max(minSize, Math.min(cx - ax, imgWidth - ax, imgHeight - ay));
      } else if (action === 's') {
        side = Math.max(minSize, Math.min(cy - ay, imgHeight - ay, imgWidth - ax));
      } else if (action === 'w') {
        side = Math.max(minSize, Math.min(aRight - cx, aRight, imgHeight - ay));
        x = aRight - side;
      } else if (action === 'n') {
        side = Math.max(minSize, Math.min(aBottom - cy, aBottom, imgWidth - ax));
        y = aBottom - side;
      } else if (action === 'se') {
        side = Math.max(minSize, Math.min(Math.max(cx - ax, cy - ay), imgWidth - ax, imgHeight - ay));
      } else if (action === 'nw') {
        side = Math.max(minSize, Math.min(Math.max(aRight - cx, aBottom - cy), aRight, aBottom));
        x = aRight - side;
        y = aBottom - side;
      } else if (action === 'ne') {
        side = Math.max(minSize, Math.min(Math.max(cx - ax, aBottom - cy), imgWidth - ax, aBottom));
        y = aBottom - side;
      } else if (action === 'sw') {
        side = Math.max(minSize, Math.min(Math.max(aRight - cx, cy - ay), aRight, imgHeight - ay));
        x = aRight - side;
      }
      cropRect = { x, y, size: side };
    };

    const strokeMask = (targetCtx, x, y, r, origOffX, origOffY) => {
      if (brushMode === 'erase') {
        targetCtx.save();
        targetCtx.globalCompositeOperation = 'destination-out';
        targetCtx.beginPath();
        targetCtx.arc(x, y, r, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.restore();
      } else {
        targetCtx.save();
        targetCtx.beginPath();
        targetCtx.arc(x, y, r, 0, Math.PI * 2);
        targetCtx.clip();
        targetCtx.globalCompositeOperation = 'source-over';
        targetCtx.drawImage(fullOrigCanvas, origOffX, origOffY);
        targetCtx.restore();
      }
    };

    const drawBrushPreview = (x, y, r) => {
      if (!overlay || !overlayCtx || brushMode === 'crop') return;
      overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      const offX = appliedCrop ? appliedCrop.x : 0;
      const offY = appliedCrop ? appliedCrop.y : 0;

      overlayCtx.save();
      overlayCtx.beginPath();
      overlayCtx.arc(x, y, r, 0, Math.PI * 2);
      overlayCtx.clip();

      if (brushMode === 'restore') {
        overlayCtx.drawImage(fullOrigCanvas, -offX, -offY);
      } else {
        // Erase preview: opaque checkerboard matching the CSS grid behind the canvas
        const rect = canvas.getBoundingClientRect();
        const step = 8 * (overlay.width / Math.max(1, rect.width));
        overlayCtx.fillStyle = '#ffffff';
        overlayCtx.fillRect(x - r, y - r, r * 2, r * 2);
        overlayCtx.fillStyle = '#cccccc';
        const startCol = Math.floor((x - r) / step);
        const endCol = Math.ceil((x + r) / step);
        const startRow = Math.floor((y - r) / step);
        const endRow = Math.ceil((y + r) / step);
        for (let row = startRow; row <= endRow; row++) {
          for (let col = startCol; col <= endCol; col++) {
            if (((col + row) & 1) === 0) {
              overlayCtx.fillRect(col * step, row * step, step, step);
            }
          }
        }
      }
      overlayCtx.restore();

      overlayCtx.save();
      overlayCtx.beginPath();
      overlayCtx.arc(x, y, r, 0, Math.PI * 2);
      overlayCtx.strokeStyle = brushMode === 'erase' ? '#ef4444' : '#22c55e';
      overlayCtx.lineWidth = Math.max(1.5, overlay.width / 350);
      overlayCtx.stroke();
      overlayCtx.restore();
    };

    const clearBrushPreview = () => {
      if (overlay && overlayCtx && brushMode !== 'crop') {
        overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      }
    };

    const LOUPE_CSS_SIZE = 160;
    const LOUPE_ZOOM = 2.5;
    const hideTouchLoupe = () => {
      loupe?.classList.add('hidden');
    };

    const drawTouchLoupe = (clientX, clientY) => {
      if (!loupe || !loupeCtx || brushMode === 'crop') {
        hideTouchLoupe();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || canvas.width <= 0) return;

      const LOUPE_GAP = 60;
      let left = Math.max(8, Math.min(window.innerWidth - LOUPE_CSS_SIZE - 8, clientX - LOUPE_CSS_SIZE / 2));
      let top = clientY - LOUPE_CSS_SIZE - LOUPE_GAP;
      if (top < 8) {
        // Near the top edge, move the loupe to the side of the finger with more room so it stays clear.
        const rightCandidate = clientX + LOUPE_GAP;
        const leftCandidate = clientX - LOUPE_CSS_SIZE - LOUPE_GAP;
        const fitsRight = rightCandidate + LOUPE_CSS_SIZE <= window.innerWidth - 8;
        const fitsLeft = leftCandidate >= 8;
        if (fitsLeft && (!fitsRight || clientX >= window.innerWidth - clientX)) {
          left = leftCandidate;
          top = Math.max(8, Math.min(window.innerHeight - LOUPE_CSS_SIZE - 8, clientY - LOUPE_CSS_SIZE / 2));
        } else if (fitsRight) {
          left = rightCandidate;
          top = Math.max(8, Math.min(window.innerHeight - LOUPE_CSS_SIZE - 8, clientY - LOUPE_CSS_SIZE / 2));
        } else {
          top = Math.min(window.innerHeight - LOUPE_CSS_SIZE - 8, clientY + LOUPE_GAP);
        }
      }
      loupe.style.left = `${Math.round(left)}px`;
      loupe.style.top = `${Math.round(top)}px`;
      loupe.classList.remove('hidden');

      const w = loupe.width;
      const h = loupe.height;
      const dprScale = w / LOUPE_CSS_SIZE;
      const pos = toCanvasPos(clientX, clientY);
      // Cap zoom so the brush ring always fits comfortably inside the loupe with surrounding context.
      const effectiveZoom = Math.max(
        0.75,
        Math.min(LOUPE_ZOOM, (LOUPE_CSS_SIZE * 0.28) / Math.max(1, brushRadius)),
      );
      const scale = effectiveZoom * dprScale * (rect.width / canvas.width);

      // Checkerboard background matching the canvas backdrop
      const cell = 8 * dprScale;
      loupeCtx.fillStyle = '#ffffff';
      loupeCtx.fillRect(0, 0, w, h);
      loupeCtx.fillStyle = '#cccccc';
      for (let row = 0; row * cell < h; row++) {
        for (let col = 0; col * cell < w; col++) {
          if (((col + row) & 1) === 0) {
            loupeCtx.fillRect(col * cell, row * cell, cell, cell);
          }
        }
      }

      // Zoomed canvas centered at the touch point
      loupeCtx.save();
      loupeCtx.translate(w / 2, h / 2);
      loupeCtx.scale(scale, scale);
      loupeCtx.translate(-pos.x, -pos.y);
      loupeCtx.drawImage(canvas, 0, 0);
      loupeCtx.restore();

      // Brush ring & center crosshair
      const ringRadius = pos.r * scale;
      loupeCtx.save();
      loupeCtx.beginPath();
      loupeCtx.arc(w / 2, h / 2, ringRadius, 0, Math.PI * 2);
      loupeCtx.strokeStyle = brushMode === 'erase' ? '#ef4444' : '#22c55e';
      loupeCtx.lineWidth = 2 * dprScale;
      loupeCtx.stroke();

      loupeCtx.beginPath();
      loupeCtx.arc(w / 2, h / 2, 1.5 * dprScale, 0, Math.PI * 2);
      loupeCtx.fillStyle = brushMode === 'erase' ? '#ef4444' : '#22c55e';
      loupeCtx.fill();
      loupeCtx.restore();
    };

    const handlePointerDown = (clientX, clientY) => {
      painting = true;
      const pos = toCanvasPos(clientX, clientY);
      if (brushMode === 'crop') {
        const cx = Math.max(0, Math.min(imgWidth, pos.x));
        const cy = Math.max(0, Math.min(imgHeight, pos.y));
        const hit = hitTestCrop(cx, cy);
        if (hit === 'move') {
          cropAction = 'move';
          moveOffset = { dx: cx - cropRect.x, dy: cy - cropRect.y };
        } else if (hit) {
          cropAction = hit;
          cropAnchor = { ...cropRect };
        } else {
          cropAction = 'draw';
          cropStart = { x: cx, y: cy };
          cropRect = { x: cx, y: cy, size: 0 };
          drawCropOverlay();
        }
        return;
      }
      const offX = appliedCrop ? appliedCrop.x : 0;
      const offY = appliedCrop ? appliedCrop.y : 0;
      pushHistory(true);
      strokeMask(ctx, pos.x, pos.y, pos.r, -offX, -offY);
      strokeMask(fullNobgCtx, pos.x + offX, pos.y + offY, pos.r, 0, 0);
      lastPaintPos = { x: pos.x, y: pos.y };
      drawBrushPreview(pos.x, pos.y, pos.r);
    };

    const handlePointerMove = (clientX, clientY) => {
      const pos = toCanvasPos(clientX, clientY);
      if (!painting) {
        if (brushMode === 'crop') {
          canvas.style.cursor = cursorForHit(hitTestCrop(pos.x, pos.y));
        } else {
          canvas.style.cursor = 'none';
          drawBrushPreview(pos.x, pos.y, pos.r);
        }
        return;
      }
      if (brushMode === 'crop') {
        const cx = Math.max(0, Math.min(imgWidth, pos.x));
        const cy = Math.max(0, Math.min(imgHeight, pos.y));
        if (cropAction === 'move' && cropRect && moveOffset) {
          cropRect.x = Math.max(0, Math.min(imgWidth - cropRect.size, cx - moveOffset.dx));
          cropRect.y = Math.max(0, Math.min(imgHeight - cropRect.size, cy - moveOffset.dy));
          drawCropOverlay();
        } else if (cropAction === 'draw' && cropStart) {
          const dx = cx - cropStart.x;
          const dy = cy - cropStart.y;
          const maxX = dx >= 0 ? imgWidth - cropStart.x : cropStart.x;
          const maxY = dy >= 0 ? imgHeight - cropStart.y : cropStart.y;
          const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), maxX, maxY);
          cropRect = {
            x: dx >= 0 ? cropStart.x : cropStart.x - side,
            y: dy >= 0 ? cropStart.y : cropStart.y - side,
            size: side,
          };
          drawCropOverlay();
        } else if (cropAction && cropAnchor) {
          resizeCropSquare(cropAction, cx, cy);
          drawCropOverlay();
        }
        return;
      }
      const offX = appliedCrop ? appliedCrop.x : 0;
      const offY = appliedCrop ? appliedCrop.y : 0;
      pushHistory(true);
      if (lastPaintPos) {
        const dx = pos.x - lastPaintPos.x;
        const dy = pos.y - lastPaintPos.y;
        const dist = Math.hypot(dx, dy);
        const step = Math.max(1, pos.r * 0.35);
        const steps = Math.ceil(dist / step);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const ix = lastPaintPos.x + dx * t;
          const iy = lastPaintPos.y + dy * t;
          strokeMask(ctx, ix, iy, pos.r, -offX, -offY);
          strokeMask(fullNobgCtx, ix + offX, iy + offY, pos.r, 0, 0);
        }
      } else {
        strokeMask(ctx, pos.x, pos.y, pos.r, -offX, -offY);
        strokeMask(fullNobgCtx, pos.x + offX, pos.y + offY, pos.r, 0, 0);
      }
      lastPaintPos = { x: pos.x, y: pos.y };
      drawBrushPreview(pos.x, pos.y, pos.r);
    };

    const handlePointerUp = () => {
      if (painting && brushMode !== 'crop') {
        lastBrushEndTime = Date.now();
        lastBrushMode = brushMode;
      }
      painting = false;
      panning = false;
      panStart = null;
      pinchState = null;
      lastPaintPos = null;
      cropAction = null;
      cropStart = null;
      cropAnchor = null;
      moveOffset = null;
    };

    const startPan = (clientX, clientY) => {
      panning = true;
      painting = false;
      clearBrushPreview();
      canvas.style.cursor = 'grabbing';
      panStart = {
        x: clientX,
        y: clientY,
        left: scrollWrap?.scrollLeft ?? 0,
        top: scrollWrap?.scrollTop ?? 0,
      };
    };

    const movePan = (clientX, clientY) => {
      if (!panning || !panStart || !scrollWrap) return;
      scrollWrap.scrollLeft = panStart.left - (clientX - panStart.x);
      scrollWrap.scrollTop = panStart.top - (clientY - panStart.y);
    };

    const onMouseDown = (e) => {
      if (e.ctrlKey || e.button === 1) {
        e.preventDefault();
        startPan(e.clientX, e.clientY);
        return;
      }
      handlePointerDown(e.clientX, e.clientY);
    };
    const onMouseMove = (e) => {
      if (panning) {
        movePan(e.clientX, e.clientY);
        return;
      }
      if (e.ctrlKey) {
        clearBrushPreview();
        canvas.style.cursor = 'grab';
        return;
      }
      handlePointerMove(e.clientX, e.clientY);
    };
    const onMouseLeave = () => clearBrushPreview();
    const onMouseUp = () => handlePointerUp();
    const onKeyDown = (e) => {
      if (e.key === 'Control' && !panning) {
        clearBrushPreview();
        canvas.style.cursor = 'grab';
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      }
    };
    const onKeyUp = (e) => {
      if (e.key === 'Control' && !panning) {
        canvas.style.cursor = brushMode === 'crop' ? 'crosshair' : 'none';
      }
    };
    const getTouchMetrics = (t0, t1) => ({
      mx: (t0.clientX + t1.clientX) / 2,
      my: (t0.clientY + t1.clientY) / 2,
      dist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
    });

    const redrawDisplayCanvas = () => {
      if (!imgWidth || !imgHeight) return;
      const view = appliedCrop ?? { x: 0, y: 0, size: imgWidth };
      const viewW = appliedCrop ? appliedCrop.size : imgWidth;
      const viewH = appliedCrop ? appliedCrop.size : imgHeight;
      ctx.clearRect(0, 0, viewW, viewH);
      ctx.drawImage(
        fullNobgCanvas,
        view.x,
        view.y,
        viewW,
        viewH,
        0,
        0,
        viewW,
        viewH,
      );
    };

    const cancelPendingTouchStroke = () => {
      if (!pendingTouchStroke) return;
      pendingTouchStroke = null;
      redrawDisplayCanvas();
    };

    const commitPendingTouchStroke = () => {
      if (!pendingTouchStroke) return;
      const { points, offX, offY, mode } = pendingTouchStroke;
      pendingTouchStroke = null;
      if (points.length === 0) return;
      const savedMode = brushMode;
      brushMode = mode;
      pushHistory(true);
      for (const pt of points) {
        strokeMask(fullNobgCtx, pt.x + offX, pt.y + offY, pt.r, 0, 0);
      }
      brushMode = savedMode;
      lastBrushEndTime = Date.now();
      lastBrushMode = mode;
    };

    const onTouchStart = (e) => {
      e.preventDefault();
      if (e.touches.length === 2) {
        cancelPendingTouchStroke();
        const { mx, my, dist } = getTouchMetrics(e.touches[0], e.touches[1]);
        painting = false;
        panning = true;
        panStart = null;
        lastPaintPos = null;
        clearBrushPreview();
        hideTouchLoupe();
        pinchState = {
          startDist: dist,
          startZoom: zoomLevel,
          lastMidX: mx,
          lastMidY: my,
        };
        return;
      }
      if (e.touches.length === 1 && !pinchState) {
        if (brushMode === 'crop') {
          handlePointerDown(e.touches[0].clientX, e.touches[0].clientY);
          return;
        }
        painting = true;
        const pos = toCanvasPos(e.touches[0].clientX, e.touches[0].clientY);
        const offX = appliedCrop ? appliedCrop.x : 0;
        const offY = appliedCrop ? appliedCrop.y : 0;
        pendingTouchStroke = {
          points: [{ x: pos.x, y: pos.y, r: pos.r }],
          offX,
          offY,
          mode: brushMode,
        };
        // Preview on display canvas only; commit to fullNobgCtx on untap.
        strokeMask(ctx, pos.x, pos.y, pos.r, -offX, -offY);
        lastPaintPos = { x: pos.x, y: pos.y };
        drawBrushPreview(pos.x, pos.y, pos.r);
        drawTouchLoupe(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onTouchMove = (e) => {
      e.preventDefault();
      if (e.touches.length === 2 && pinchState) {
        const { mx, my, dist } = getTouchMetrics(e.touches[0], e.touches[1]);
        if (scrollWrap) {
          scrollWrap.scrollLeft -= mx - pinchState.lastMidX;
          scrollWrap.scrollTop -= my - pinchState.lastMidY;
        }
        pinchState.lastMidX = mx;
        pinchState.lastMidY = my;

        if (brushMode !== 'crop' && pinchState.startDist > 0) {
          const targetZoom = pinchState.startZoom * (dist / pinchState.startDist);
          applyZoom(targetZoom, mx, my);
        }
        return;
      }
      if (!panning && e.touches.length === 1) {
        if (brushMode === 'crop' || !pendingTouchStroke) {
          handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
          if (painting) {
            drawTouchLoupe(e.touches[0].clientX, e.touches[0].clientY);
          }
          return;
        }
        const pos = toCanvasPos(e.touches[0].clientX, e.touches[0].clientY);
        const { offX, offY } = pendingTouchStroke;
        if (lastPaintPos) {
          const dx = pos.x - lastPaintPos.x;
          const dy = pos.y - lastPaintPos.y;
          const dist = Math.hypot(dx, dy);
          const step = Math.max(1, pos.r * 0.35);
          const steps = Math.ceil(dist / step);
          for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const ix = lastPaintPos.x + dx * t;
            const iy = lastPaintPos.y + dy * t;
            pendingTouchStroke.points.push({ x: ix, y: iy, r: pos.r });
            strokeMask(ctx, ix, iy, pos.r, -offX, -offY);
          }
        } else {
          pendingTouchStroke.points.push({ x: pos.x, y: pos.y, r: pos.r });
          strokeMask(ctx, pos.x, pos.y, pos.r, -offX, -offY);
        }
        lastPaintPos = { x: pos.x, y: pos.y };
        drawBrushPreview(pos.x, pos.y, pos.r);
        drawTouchLoupe(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onTouchEnd = (e) => {
      if (e.type === 'touchcancel') {
        cancelPendingTouchStroke();
        handlePointerUp();
        clearBrushPreview();
        hideTouchLoupe();
        return;
      }
      if (e.touches.length < 2) {
        pinchState = null;
      }
      if (e.touches.length === 0) {
        commitPendingTouchStroke();
        handlePointerUp();
        clearBrushPreview();
        hideTouchLoupe();
      } else {
        cancelPendingTouchStroke();
        panning = false;
        hideTouchLoupe();
      }
    };

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('mouseleave', onMouseLeave);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd);
    canvas.addEventListener('touchcancel', onTouchEnd);

    // --- Exclusive modal mode switching ---
    const setMode = (mode) => {
      brushMode = mode;
      const btns = [
        [eraseBtn, 'erase'],
        [restoreBtn, 'restore'],
        [cropBtn, 'crop'],
      ];
      for (const [btn, m] of btns) {
        if (!btn) continue;
        btn.classList.toggle('btn-primary', mode === m);
        btn.classList.toggle('btn-ghost', mode !== m);
      }
      sizeWrap?.classList.toggle('hidden', mode === 'crop');
      cropControls?.classList.toggle('hidden', mode !== 'crop');
      if (mode === 'crop') {
        applyZoom(1);
        hideTouchLoupe();
        hideBrushSizePreview();
      }
      canvas.style.cursor = mode === 'crop' ? 'crosshair' : 'none';
      syncCanvasView();
    };

    const onZoomOut = () => applyZoom(zoomLevel - 0.5);
    const onZoomIn = () => applyZoom(zoomLevel + 0.5);
    const onZoomReset = () => applyZoom(1);
    const onWheel = (e) => {
      if (brushMode === 'crop') return;
      e.preventDefault();
      if (e.ctrlKey) {
        const step = e.deltaY < 0 ? 0.25 : -0.25;
        applyZoom(zoomLevel + step, e.clientX, e.clientY);
        clearBrushPreview();
      } else {
        const min = Number(sizeInput.min || 4);
        const max = Number(sizeInput.max || 80);
        const delta = e.deltaY < 0 ? 4 : -4;
        brushRadius = Math.max(min, Math.min(max, brushRadius + delta));
        sizeInput.value = String(brushRadius);
        if (sizeValueEl) sizeValueEl.textContent = String(brushRadius);
        showBrushSizePreview(600);
        const pos = toCanvasPos(e.clientX, e.clientY);
        drawBrushPreview(pos.x, pos.y, pos.r);
      }
    };

    zoomOutBtn?.addEventListener('click', onZoomOut);
    zoomInBtn?.addEventListener('click', onZoomIn);
    zoomResetBtn?.addEventListener('click', onZoomReset);
    canvas.addEventListener('wheel', onWheel, { passive: false });

    const onEraseClick = () => setMode('erase');
    const onRestoreClick = () => setMode('restore');
    const onCropClick = () => setMode('crop');
    const onApplyCrop = () => {
      if (cropRect && cropRect.size >= 16) {
        pushHistory();
        appliedCrop = {
          x: Math.round(cropRect.x),
          y: Math.round(cropRect.y),
          size: Math.round(cropRect.size),
        };
      }
      setMode('erase');
    };
    const onAutoCrop = () => {
      cropRect = computeAutoCropRect(cropRect && cropRect.size >= 24 ? cropRect : appliedCrop);
      drawCropOverlay();
    };
    const onClearCrop = () => {
      pushHistory();
      cropRect = null;
      appliedCrop = null;
      drawCropOverlay();
    };
    const onSizeChange = () => {
      brushRadius = Number(sizeInput.value);
      if (sizeValueEl) sizeValueEl.textContent = String(brushRadius);
      showBrushSizePreview();
    };
    const onSizeStart = () => showBrushSizePreview();
    const onSizeEnd = () => hideBrushSizePreview();
    const onAutoBgClick = async () => {
      if (!onAutoRemoveBg || !autoBgBtn || !imgWidth || !imgHeight) return;
      const origLabel = autoBgBtn.textContent;
      autoBgBtn.disabled = true;
      autoBgBtn.textContent = 'Removing...';
      try {
        const maskedBlob = await fullNobgCanvas.convertToBlob({ type: 'image/png' });
        const resultBlob = await onAutoRemoveBg(maskedBlob);
        if (resultBlob) {
          const url = URL.createObjectURL(resultBlob);
          try {
            const img = new Image();
            await new Promise((res, rej) => {
              img.onload = res;
              img.onerror = rej;
              img.src = url;
            });
            pushHistory();
            fullNobgCtx.clearRect(0, 0, imgWidth, imgHeight);
            fullNobgCtx.drawImage(img, 0, 0, imgWidth, imgHeight);
            if (!appliedCrop) {
              const autoCrop = computeAutoCropRect();
              if (autoCrop && autoCrop.size >= 16) {
                appliedCrop = autoCrop;
                cropRect = { ...autoCrop };
              }
            }
            syncCanvasView();
          } finally {
            URL.revokeObjectURL(url);
          }
        }
      } catch (err) {
        console.warn('[auto-bg] Failed:', err);
      } finally {
        autoBgBtn.disabled = false;
        autoBgBtn.textContent = origLabel;
      }
    };

    eraseBtn.addEventListener('click', onEraseClick);
    restoreBtn.addEventListener('click', onRestoreClick);
    cropBtn?.addEventListener('click', onCropClick);
    autoCropBtn?.addEventListener('click', onAutoCrop);
    applyCropBtn?.addEventListener('click', onApplyCrop);
    clearCropBtn?.addEventListener('click', onClearCrop);
    undoBtn?.addEventListener('click', doUndo);
    if (autoBgBtn) {
      autoBgBtn.classList.toggle('hidden', !onAutoRemoveBg);
      autoBgBtn.addEventListener('click', onAutoBgClick);
    }
    sizeInput.addEventListener('input', onSizeChange);
    sizeInput.addEventListener('pointerdown', onSizeStart);
    sizeInput.addEventListener('touchstart', onSizeStart, { passive: true });
    sizeInput.addEventListener('pointerup', onSizeEnd);
    sizeInput.addEventListener('touchend', onSizeEnd);
    sizeInput.addEventListener('touchcancel', onSizeEnd);
    sizeInput.addEventListener('blur', onSizeEnd);

    brushRadius = Number(sizeInput.value);
    if (sizeValueEl) sizeValueEl.textContent = String(brushRadius);
    updateHistoryBtns();
    applyZoom(1);
    setMode('erase');

    // --- Accept / Skip / Cancel ---
    const acceptBtn = document.getElementById('maskEditorAccept');
    const skipBtn = document.getElementById('maskEditorSkip');

    const cleanup = ({ keepOpen = false } = {}) => {
      if (activeSessionCancel === cancelSession) {
        activeSessionCancel = null;
      }
      dialog.removeEventListener('close', onDialogClose);
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      eraseBtn.removeEventListener('click', onEraseClick);
      restoreBtn.removeEventListener('click', onRestoreClick);
      cropBtn?.removeEventListener('click', onCropClick);
      autoCropBtn?.removeEventListener('click', onAutoCrop);
      applyCropBtn?.removeEventListener('click', onApplyCrop);
      clearCropBtn?.removeEventListener('click', onClearCrop);
      zoomOutBtn?.removeEventListener('click', onZoomOut);
      zoomInBtn?.removeEventListener('click', onZoomIn);
      zoomResetBtn?.removeEventListener('click', onZoomReset);
      undoBtn?.removeEventListener('click', doUndo);
      autoBgBtn?.removeEventListener('click', onAutoBgClick);
      autoBgBtn?.classList.add('hidden');
      if (autoBgBtn) autoBgBtn.disabled = false;
      acceptBtn.disabled = false;
      canvas.removeEventListener('wheel', onWheel);
      sizeInput.removeEventListener('input', onSizeChange);
      sizeInput.removeEventListener('pointerdown', onSizeStart);
      sizeInput.removeEventListener('touchstart', onSizeStart);
      sizeInput.removeEventListener('pointerup', onSizeEnd);
      sizeInput.removeEventListener('touchend', onSizeEnd);
      sizeInput.removeEventListener('touchcancel', onSizeEnd);
      sizeInput.removeEventListener('blur', onSizeEnd);
      acceptBtn.removeEventListener('click', onAccept);
      skipBtn.removeEventListener('click', onSkip);
      if (overlay && overlayCtx) {
        overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      }
      applyCropBtn?.classList.add('hidden');
      hideTouchLoupe();
      hideBrushSizePreview();
      applyZoom(1);
      if (!keepOpen && dialog.open) dialog.close();
    };

    const cancelSession = ({ keepOpen = false } = {}) => {
      if (cancelled) return;
      cancelled = true;
      cleanup({ keepOpen });
      resolve(null);
    };

    const onDialogClose = () => {
      cancelSession({ keepOpen: true });
    };

    activeSessionCancel = cancelSession;
    dialog.addEventListener('close', onDialogClose);

    if (autoMaskPromise) {
      acceptBtn.disabled = true;
      if (autoBgBtn) autoBgBtn.disabled = true;
      Promise.all([autoMaskPromise, bothReadyPromise])
        .then(async ([maskedBlob]) => {
          if (cancelled || !maskedBlob) return;
          const url = URL.createObjectURL(maskedBlob);
          try {
            const img = new Image();
            await new Promise((res, rej) => {
              img.onload = res;
              img.onerror = rej;
              img.src = url;
            });
            if (cancelled) return;
            latestNobgBlob = maskedBlob;
            pushHistory();
            fullNobgCtx.clearRect(0, 0, imgWidth, imgHeight);
            fullNobgCtx.drawImage(img, 0, 0, imgWidth, imgHeight);
            if (!appliedCrop) {
              const autoCrop = computeAutoCropRect();
              if (autoCrop && autoCrop.size >= 16) {
                appliedCrop = autoCrop;
                cropRect = { ...autoCrop };
              }
            }
            syncCanvasView();
          } finally {
            URL.revokeObjectURL(url);
          }
        })
        .catch((err) => {
          console.warn('[bg-removal] Processing failed, keeping unmasked image:', err);
        })
        .finally(() => {
          if (cancelled) return;
          acceptBtn.disabled = false;
          if (autoBgBtn) autoBgBtn.disabled = false;
          onAutoMaskSettled?.();
        });
    }

    const onAccept = async () => {
      if (cancelled) return;
      const finalCrop =
        brushMode === 'crop' && cropRect && cropRect.size >= 16
          ? cropRect
          : appliedCrop;
      const normalizedCrop =
        finalCrop && finalCrop.size >= 16 && imgWidth > 0 && imgHeight > 0
          ? {
              x: finalCrop.x / imgWidth,
              y: finalCrop.y / imgHeight,
              size: finalCrop.size / Math.min(imgWidth, imgHeight),
            }
          : null;
      cancelled = true;
      cleanup();
      const out = await fullNobgCanvas.convertToBlob({
        type: 'image/webp',
        quality: 0.92,
      });
      if (normalizedCrop && out) out.cropRect = normalizedCrop;
      resolve(out ?? latestNobgBlob);
    };

    const onSkip = () => {
      if (cancelled) return;
      cancelled = true;
      cleanup();
      resolve(latestNobgBlob);
    };

    acceptBtn.addEventListener('click', onAccept);
    skipBtn.addEventListener('click', onSkip);

    if (!dialog.open) dialog.showModal();
  });
}
