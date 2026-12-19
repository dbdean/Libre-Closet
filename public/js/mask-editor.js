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
    const loupe = document.getElementById('maskTouchLoupe');
    const loupeCtx = loupe ? loupe.getContext('2d') : null;

    // Off-screen canvas holding the original image pixels for the restore brush.
    const originalCanvas = new OffscreenCanvas(1, 1);
    const origCtx = originalCanvas.getContext('2d');

    let brushMode = 'erase'; // 'erase' | 'restore'
    let brushRadius = 20;
    let painting = false;
    let lastPaintPos = null;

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

    const strokeAt = (x, y, r) => {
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

    const paint = (clientX, clientY) => {
      const { x, y, r } = toCanvasPos(clientX, clientY);
      if (lastPaintPos) {
        const dx = x - lastPaintPos.x;
        const dy = y - lastPaintPos.y;
        const dist = Math.hypot(dx, dy);
        const step = Math.max(1, r * 0.35);
        const steps = Math.ceil(dist / step);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          strokeAt(lastPaintPos.x + dx * t, lastPaintPos.y + dy * t, r);
        }
      } else {
        strokeAt(x, y, r);
      }
      lastPaintPos = { x, y };
    };

    const LOUPE_CSS_SIZE = 112;
    const LOUPE_ZOOM = 2.5;
    const hideTouchLoupe = () => {
      loupe?.classList.add('hidden');
    };

    const drawTouchLoupe = (clientX, clientY) => {
      if (!loupe || !loupeCtx) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || canvas.width <= 0) return;

      const left = Math.max(8, Math.min(window.innerWidth - LOUPE_CSS_SIZE - 8, clientX - LOUPE_CSS_SIZE / 2));
      let top = clientY - LOUPE_CSS_SIZE - 34;
      if (top < 8) {
        top = Math.min(window.innerHeight - LOUPE_CSS_SIZE - 8, clientY + 44);
      }
      loupe.style.left = `${Math.round(left)}px`;
      loupe.style.top = `${Math.round(top)}px`;
      loupe.classList.remove('hidden');

      const w = loupe.width;
      const h = loupe.height;
      const dprScale = w / LOUPE_CSS_SIZE;
      const pos = toCanvasPos(clientX, clientY);
      const scale = LOUPE_ZOOM * dprScale * (rect.width / canvas.width);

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

      loupeCtx.save();
      loupeCtx.translate(w / 2, h / 2);
      loupeCtx.scale(scale, scale);
      loupeCtx.translate(-pos.x, -pos.y);
      loupeCtx.drawImage(canvas, 0, 0);
      loupeCtx.restore();

      loupeCtx.save();
      loupeCtx.beginPath();
      loupeCtx.arc(w / 2, h / 2, pos.r * scale, 0, Math.PI * 2);
      loupeCtx.strokeStyle = brushMode === 'erase' ? '#ef4444' : '#22c55e';
      loupeCtx.lineWidth = 2 * dprScale;
      loupeCtx.stroke();

      loupeCtx.beginPath();
      loupeCtx.arc(w / 2, h / 2, 1.5 * dprScale, 0, Math.PI * 2);
      loupeCtx.fillStyle = brushMode === 'erase' ? '#ef4444' : '#22c55e';
      loupeCtx.fill();
      loupeCtx.restore();
    };

    // --- Mouse events ---
    const onMouseDown = (e) => { painting = true; lastPaintPos = null; paint(e.clientX, e.clientY); };
    const onMouseMove = (e) => { if (painting) paint(e.clientX, e.clientY); };
    const onMouseUp = () => { painting = false; lastPaintPos = null; };

    // --- Touch events ---
    const onTouchStart = (e) => {
      e.preventDefault();
      if (e.touches.length === 1) {
        painting = true;
        lastPaintPos = null;
        paint(e.touches[0].clientX, e.touches[0].clientY);
        drawTouchLoupe(e.touches[0].clientX, e.touches[0].clientY);
      } else {
        painting = false;
        lastPaintPos = null;
        hideTouchLoupe();
      }
    };
    const onTouchMove = (e) => {
      e.preventDefault();
      if (painting && e.touches.length === 1) {
        paint(e.touches[0].clientX, e.touches[0].clientY);
        drawTouchLoupe(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onTouchEnd = () => {
      painting = false;
      lastPaintPos = null;
      hideTouchLoupe();
    };

    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd);
    canvas.addEventListener('touchcancel', onTouchEnd);

    // --- Brush mode toggle ---
    const eraseBtn = document.getElementById('maskBrushErase');
    const restoreBtn = document.getElementById('maskBrushRestore');
    const sizeInput = document.getElementById('maskBrushSize');

    const onEraseClick = () => {
      brushMode = 'erase';
      eraseBtn.classList.add('btn-active');
      restoreBtn.classList.remove('btn-active');
    };
    const onRestoreClick = () => {
      brushMode = 'restore';
      restoreBtn.classList.add('btn-active');
      eraseBtn.classList.remove('btn-active');
    };
    const onSizeChange = () => {
      brushRadius = Number(sizeInput.value);
    };

    eraseBtn.addEventListener('click', onEraseClick);
    restoreBtn.addEventListener('click', onRestoreClick);
    sizeInput.addEventListener('input', onSizeChange);

    // Set initial UI state.
    brushRadius = Number(sizeInput.value);
    eraseBtn.classList.add('btn-active');
    restoreBtn.classList.remove('btn-active');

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
      canvas.removeEventListener('touchcancel', onTouchEnd);
      hideTouchLoupe();
      eraseBtn.removeEventListener('click', onEraseClick);
      restoreBtn.removeEventListener('click', onRestoreClick);
      sizeInput.removeEventListener('input', onSizeChange);
      acceptBtn.removeEventListener('click', onAccept);
      skipBtn.removeEventListener('click', onSkip);
      dialog.close();
    };

    const onAccept = () => {
      cleanup();
      canvas.toBlob((blob) => resolve(blob ?? nobgBlob), 'image/webp', 0.92);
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
