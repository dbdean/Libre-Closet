/**
 * Opens the mask editor dialog for manual background cleanup.
 * @param {File} originalFile - The original (un-processed) image file.
 * @param {Blob} nobgBlob - The background-removed blob from @imgly/background-removal.
 * @returns {Promise<Blob>} Resolves with the final (possibly edited) blob.
 */

export function openMaskEditor(originalFile, nobgBlob) {
  return new Promise((resolve) => {
    const dialog = document.getElementById('maskEditorDialog');
    const canvas = document.getElementById('maskEditorCanvas');
    const ctx = canvas.getContext('2d');
    const overlay = document.getElementById('maskCropOverlay');
    const overlayCtx = overlay ? overlay.getContext('2d') : null;

    // Off-screen canvas holding the original image pixels for the restore brush.
    const originalCanvas = new OffscreenCanvas(1, 1);
    const origCtx = originalCanvas.getContext('2d');

    let brushMode = 'erase'; // 'erase' | 'restore' | 'crop'
    let brushRadius = 20;
    let painting = false;
    let cropStart = null;
    let cropRect = null; // { x, y, size } in canvas pixel coordinates

    const clearCropBtn = document.getElementById('maskCropClear');

    const drawCropOverlay = () => {
      if (!overlay || !overlayCtx) return;
      overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      if (!cropRect || cropRect.size < 4) {
        clearCropBtn?.classList.add('hidden');
        return;
      }
      clearCropBtn?.classList.remove('hidden');
      const { x, y, size } = cropRect;
      overlayCtx.save();
      overlayCtx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      overlayCtx.fillRect(0, 0, overlay.width, overlay.height);
      overlayCtx.clearRect(x, y, size, size);

      overlayCtx.strokeStyle = '#ffffff';
      overlayCtx.lineWidth = Math.max(2, overlay.width / 300);
      overlayCtx.strokeRect(x, y, size, size);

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

    // --- Load both images ---
    const nobgUrl = URL.createObjectURL(nobgBlob);
    const origUrl = URL.createObjectURL(originalFile);

    const nobgImg = new Image();
    const origImg = new Image();

    let nobgReady = false;
    let origReady = false;

    const onBothReady = () => {
      if (!nobgReady || !origReady) return;

      canvas.width = nobgImg.naturalWidth;
      canvas.height = nobgImg.naturalHeight;
      if (overlay) {
        overlay.width = nobgImg.naturalWidth;
        overlay.height = nobgImg.naturalHeight;
        drawCropOverlay();
      }
      originalCanvas.width = nobgImg.naturalWidth;
      originalCanvas.height = nobgImg.naturalHeight;

      // Draw original into off-screen canvas (for restore sampling).
      origCtx.drawImage(origImg, 0, 0, originalCanvas.width, originalCanvas.height);

      // Draw no-bg result onto the visible canvas.
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(nobgImg, 0, 0);

      URL.revokeObjectURL(nobgUrl);
      URL.revokeObjectURL(origUrl);
    };

    nobgImg.onload = () => { nobgReady = true; onBothReady(); };
    origImg.onload = () => { origReady = true; onBothReady(); };
    nobgImg.src = nobgUrl;
    origImg.src = origUrl;

    // --- Brush helpers ---

    /** Convert a MouseEvent or Touch to canvas-space coordinates. */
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

    const updateCrop = (clientX, clientY) => {
      if (!cropStart) return;
      const pos = toCanvasPos(clientX, clientY);
      const curX = Math.max(0, Math.min(canvas.width, pos.x));
      const curY = Math.max(0, Math.min(canvas.height, pos.y));
      const dx = curX - cropStart.x;
      const dy = curY - cropStart.y;
      const maxRight = dx >= 0 ? canvas.width - cropStart.x : cropStart.x;
      const maxDown = dy >= 0 ? canvas.height - cropStart.y : cropStart.y;
      const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), maxRight, maxDown);
      const x = dx >= 0 ? cropStart.x : cropStart.x - side;
      const y = dy >= 0 ? cropStart.y : cropStart.y - side;
      cropRect = { x, y, size: side };
      drawCropOverlay();
    };

    const paint = (clientX, clientY) => {
      if (brushMode === 'crop') {
        updateCrop(clientX, clientY);
        return;
      }
      const { x, y, r } = toCanvasPos(clientX, clientY);

      if (brushMode === 'erase') {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else {
        // Restore: copy a circular region from the original off-screen canvas.
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(originalCanvas, 0, 0);
        ctx.restore();
      }
    };

    // --- Mouse events ---
    const onMouseDown = (e) => {
      painting = true;
      if (brushMode === 'crop') {
        const pos = toCanvasPos(e.clientX, e.clientY);
        cropStart = {
          x: Math.max(0, Math.min(canvas.width, pos.x)),
          y: Math.max(0, Math.min(canvas.height, pos.y)),
        };
      }
      paint(e.clientX, e.clientY);
    };
    const onMouseMove = (e) => { if (painting) paint(e.clientX, e.clientY); };
    const onMouseUp = () => { painting = false; cropStart = null; };

    // --- Touch events ---
    const onTouchStart = (e) => {
      e.preventDefault();
      painting = true;
      if (brushMode === 'crop') {
        const pos = toCanvasPos(e.touches[0].clientX, e.touches[0].clientY);
        cropStart = {
          x: Math.max(0, Math.min(canvas.width, pos.x)),
          y: Math.max(0, Math.min(canvas.height, pos.y)),
        };
      }
      paint(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onTouchMove = (e) => {
      e.preventDefault();
      if (painting) paint(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onTouchEnd = () => { painting = false; cropStart = null; };

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd);

    // --- Brush mode toggle ---
    const eraseBtn = document.getElementById('maskBrushErase');
    const restoreBtn = document.getElementById('maskBrushRestore');
    const cropBtn = document.getElementById('maskBrushCrop');
    const sizeInput = document.getElementById('maskBrushSize');

    const setMode = (mode) => {
      brushMode = mode;
      eraseBtn.classList.toggle('btn-active', mode === 'erase');
      restoreBtn.classList.toggle('btn-active', mode === 'restore');
      cropBtn?.classList.toggle('btn-active', mode === 'crop');
    };
    const onEraseClick = () => setMode('erase');
    const onRestoreClick = () => setMode('restore');
    const onCropClick = () => setMode('crop');
    const onClearCrop = () => {
      cropRect = null;
      drawCropOverlay();
    };
    const onSizeChange = () => {
      brushRadius = Number(sizeInput.value);
    };

    eraseBtn.addEventListener('click', onEraseClick);
    restoreBtn.addEventListener('click', onRestoreClick);
    cropBtn?.addEventListener('click', onCropClick);
    clearCropBtn?.addEventListener('click', onClearCrop);
    sizeInput.addEventListener('input', onSizeChange);

    // Set initial UI state.
    brushRadius = Number(sizeInput.value);
    setMode('erase');

    // --- Accept / Skip ---
    const acceptBtn = document.getElementById('maskEditorAccept');
    const skipBtn = document.getElementById('maskEditorSkip');

    const cleanup = () => {
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      eraseBtn.removeEventListener('click', onEraseClick);
      restoreBtn.removeEventListener('click', onRestoreClick);
      cropBtn?.removeEventListener('click', onCropClick);
      clearCropBtn?.removeEventListener('click', onClearCrop);
      sizeInput.removeEventListener('input', onSizeChange);
      acceptBtn.removeEventListener('click', onAccept);
      skipBtn.removeEventListener('click', onSkip);
      if (overlay && overlayCtx) {
        overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
      }
      clearCropBtn?.classList.add('hidden');
      dialog.close();
    };

    const onAccept = () => {
      const normalizedCrop =
        cropRect && cropRect.size >= 16 && canvas.width > 0 && canvas.height > 0
          ? {
              x: cropRect.x / canvas.width,
              y: cropRect.y / canvas.height,
              size: cropRect.size / Math.min(canvas.width, canvas.height),
            }
          : null;
      cleanup();
      canvas.toBlob((blob) => {
        const out = blob ?? nobgBlob;
        if (normalizedCrop && out) out.cropRect = normalizedCrop;
        resolve(out);
      }, 'image/webp', 0.92);
    };

    const onSkip = () => {
      cleanup();
      resolve(nobgBlob);
    };

    acceptBtn.addEventListener('click', onAccept);
    skipBtn.addEventListener('click', onSkip);

    dialog.showModal();
  });
}
