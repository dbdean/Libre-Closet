const ALPHA_THRESHOLD = 20;
const SAMPLE_SIZE = 160;

const alphaCache = new WeakMap();

function getAlphaSampler(img) {
  if (alphaCache.has(img)) return alphaCache.get(img);
  if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    // Mirror object-contain centering inside a 1:1 box
    const aspect = img.naturalWidth / img.naturalHeight;
    let dw = SAMPLE_SIZE;
    let dh = SAMPLE_SIZE;
    let dx = 0;
    let dy = 0;
    if (aspect > 1) {
      dh = SAMPLE_SIZE / aspect;
      dy = (SAMPLE_SIZE - dh) / 2;
    } else if (aspect < 1) {
      dw = SAMPLE_SIZE * aspect;
      dx = (SAMPLE_SIZE - dw) / 2;
    }
    ctx.drawImage(img, dx, dy, dw, dh);
    const data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    const sampler = (u, v) => {
      if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
      const px = Math.min(SAMPLE_SIZE - 1, Math.max(0, Math.floor(u * SAMPLE_SIZE)));
      const py = Math.min(SAMPLE_SIZE - 1, Math.max(0, Math.floor(v * SAMPLE_SIZE)));
      return data[(py * SAMPLE_SIZE + px) * 4 + 3];
    };
    alphaCache.set(img, sampler);
    return sampler;
  } catch {
    return null;
  }
}

function hitTestItem(itemEl, containerRect, clientX, clientY) {
  const xPct = Number(itemEl.dataset.x);
  const yPct = Number(itemEl.dataset.y);
  const rotDeg = Number(itemEl.dataset.rotation || 0);
  const scale = Number(itemEl.dataset.scale || 1);
  if (!Number.isFinite(xPct) || !Number.isFinite(yPct) || !scale) return false;

  const cx = containerRect.left + (xPct / 1000) * containerRect.width;
  const cy = containerRect.top + (yPct / 1000) * containerRect.height;
  const baseSize = containerRect.width * 0.38;
  if (!baseSize) return false;

  const dx = clientX - cx;
  const dy = clientY - cy;
  const rad = (-rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = (dx * cos - dy * sin) / scale;
  const ly = (dx * sin + dy * cos) / scale;

  const u = lx / baseSize + 0.5;
  const v = ly / baseSize + 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;

  const img = itemEl.querySelector('img');
  if (!img) return true;
  const sampler = getAlphaSampler(img);
  if (!sampler) return true;
  return sampler(u, v) > ALPHA_THRESHOLD;
}

export function initFlatLayShowHitTest(containerId = 'flatlay-show-canvas') {
  const container = document.getElementById(containerId);
  if (!container) return;

  const labelEl = document.getElementById('flatlay-hover-label');
  const items = Array.from(container.querySelectorAll('.flatlay-collage-item'));
  if (!items.length) return;

  // Top-most items first (reverse DOM order, which is sorted by zIndex asc)
  const topDown = items.slice().reverse();
  let currentHovered = null;

  function setHovered(target) {
    if (currentHovered === target) return;
    if (currentHovered) {
      currentHovered.classList.remove('is-hovered', 'pointer-events-auto');
      currentHovered.classList.add('pointer-events-none');
    }
    currentHovered = target;
    if (target) {
      target.classList.add('is-hovered', 'pointer-events-auto');
      target.classList.remove('pointer-events-none');
      container.style.cursor = 'pointer';
      if (labelEl) {
        labelEl.textContent = target.dataset.garmentName || '';
        labelEl.classList.toggle('hidden', !labelEl.textContent);
      }
    } else {
      container.style.cursor = '';
      if (labelEl) {
        labelEl.textContent = '';
        labelEl.classList.add('hidden');
      }
    }
  }

  function findHit(clientX, clientY) {
    const rect = container.getBoundingClientRect();
    for (const item of topDown) {
      if (hitTestItem(item, rect, clientX, clientY)) {
        return item;
      }
    }
    return null;
  }

  container.addEventListener('pointermove', (e) => {
    setHovered(findHit(e.clientX, e.clientY));
  });

  container.addEventListener('pointerdown', (e) => {
    setHovered(findHit(e.clientX, e.clientY));
  });

  container.addEventListener('pointerleave', () => {
    setHovered(null);
  });
}
