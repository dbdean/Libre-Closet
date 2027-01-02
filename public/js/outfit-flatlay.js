import {
  garmentImageStatusClass,
  createGarmentStatusOverlay,
} from './garment-status.js';

const CATEGORY_DEFAULTS = {
  tops: { x: 420, y: 310, scale: 1.05, zIndex: 20 },
  outerwear: { x: 640, y: 330, scale: 1.05, zIndex: 30 },
  dresses: { x: 450, y: 450, scale: 1.15, zIndex: 20 },
  bottoms: { x: 440, y: 670, scale: 1.05, zIndex: 15 },
  footwear: { x: 700, y: 760, scale: 0.78, zIndex: 25 },
  bags: { x: 730, y: 540, scale: 0.82, zIndex: 35 },
  accessories: { x: 240, y: 260, scale: 0.68, zIndex: 40 },
  other: { x: 500, y: 500, scale: 0.95, zIndex: 20 },
};

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function getSmartTransform(category, existingItems) {
  const base = CATEGORY_DEFAULTS[category] || CATEGORY_DEFAULTS.other;
  let offset = 0;
  for (const item of existingItems) {
    if (item.category === category) offset += 1;
  }
  const step = offset % 4;
  const dx = step === 0 ? 0 : (step % 2 === 1 ? 1 : -1) * 55 * Math.ceil(step / 2);
  const dy = step === 0 ? 0 : 40 * step;
  const maxZ = existingItems.reduce((m, it) => Math.max(m, it.zIndex || 20), 10);
  return {
    position: {
      x: clamp(base.x + dx, 80, 920),
      y: clamp(base.y + dy, 80, 920),
    },
    rotation: 0,
    scale: base.scale,
    zIndex: Math.max(base.zIndex, maxZ + 1),
  };
}

export function initOutfitFlatLay({ initialItems = [] } = {}) {
  const canvas = document.getElementById('flatlay-canvas');
  const emptyState = document.getElementById('flatlay-empty');
  const slotsInput = document.getElementById('flatlay-slots-json');
  const toolbar = document.getElementById('flatlay-toolbar');
  const selectedLabel = document.getElementById('flatlay-selected-name');
  const strip = document.getElementById('flatlay-items-strip');
  if (!canvas || !slotsInput) return;

  const items = initialItems.map((it, idx) => ({
    garmentId: Number(it.garmentId),
    category: it.category || 'other',
    name: it.name || `Garment #${it.garmentId}`,
    photo: it.photo || null,
    archived: Boolean(it.archived),
    archiveReason: it.archiveReason ?? null,
    removed: Boolean(it.removed),
    removalReason: it.removalReason ?? null,
    position: {
      x: clamp(Number(it.position?.x ?? 500), 0, 1000),
      y: clamp(Number(it.position?.y ?? 500), 0, 1000),
    },
    rotation: clamp(Number(it.rotation ?? 0), -360, 360),
    scale: clamp(Number(it.scale ?? 1), 0.25, 2.5),
    zIndex: Number.isFinite(Number(it.zIndex)) ? Number(it.zIndex) : 20 + idx,
  }));

  let selectedId = null;
  let dragState = null;

  function syncInput() {
    const serialized = items
      .slice()
      .sort((a, b) => a.zIndex - b.zIndex)
      .map((it) => ({
        category: it.category,
        garmentId: it.garmentId,
        position: {
          x: Math.round(it.position.x),
          y: Math.round(it.position.y),
        },
        rotation: Math.round(it.rotation),
        scale: Math.round(it.scale * 100) / 100,
        zIndex: Math.round(it.zIndex),
      }));
    slotsInput.value = JSON.stringify(serialized);
  }

  function updateToolbar() {
    const sel = items.find((it) => it.garmentId === selectedId) || null;
    if (!toolbar) return;
    if (!sel) {
      toolbar.classList.add('hidden');
      return;
    }
    toolbar.classList.remove('hidden');
    if (selectedLabel) selectedLabel.textContent = sel.name;
  }

  function renderStrip() {
    if (!strip) return;
    strip.innerHTML = '';
    if (items.length === 0) {
      strip.classList.add('hidden');
      return;
    }
    strip.classList.remove('hidden');
    const sorted = items.slice().sort((a, b) => a.zIndex - b.zIndex);
    for (const it of sorted) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const isSelected = it.garmentId === selectedId;
      chip.className = `btn btn-xs gap-1 shrink-0 ${isSelected ? 'btn-primary' : 'btn-ghost bg-base-200'}`;
      chip.textContent = it.name;
      chip.addEventListener('click', () => {
        selectedId = it.garmentId;
        render();
      });
      strip.appendChild(chip);
    }
  }

  function applyItemTransform(el, item) {
    el.style.left = `${item.position.x / 10}%`;
    el.style.top = `${item.position.y / 10}%`;
    el.style.zIndex = String(item.zIndex);
    el.style.transform = `translate(-50%, -50%) rotate(${item.rotation}deg) scale(${item.scale})`;
    el.style.setProperty('--flatlay-scale', String(item.scale));
    el.style.setProperty('--flatlay-rotation', String(item.rotation));
  }

  function render() {
    canvas.querySelectorAll('.flatlay-item').forEach((n) => n.remove());
    if (emptyState) {
      emptyState.classList.toggle('hidden', items.length > 0);
    }

    const sorted = items.slice().sort((a, b) => a.zIndex - b.zIndex);
    for (const item of sorted) {
      const isSelected = item.garmentId === selectedId;
      const el = document.createElement('div');
      el.className = `flatlay-item absolute w-[38%] cursor-grab active:cursor-grabbing touch-none select-none transition-shadow ${
        isSelected ? 'ring-2 ring-primary rounded-box bg-base-100/20' : ''
      }`;
      el.dataset.garmentId = String(item.garmentId);
      el.style.transformOrigin = 'center center';
      applyItemTransform(el, item);

      if (item.photo) {
        const img = document.createElement('img');
        img.src = item.photo;
        img.alt = item.name;
        img.draggable = false;
        const statusClass = garmentImageStatusClass(item);
        img.className = `block w-full aspect-square object-contain pointer-events-none select-none drop-shadow-sm ${statusClass}`;
        el.appendChild(img);
      } else {
        const fallback = document.createElement('div');
        fallback.className =
          `aspect-square w-full rounded-box bg-base-300/90 flex items-center justify-center p-2 text-xs text-center text-base-content/70 pointer-events-none ${garmentImageStatusClass(item)}`;
        fallback.textContent = item.name;
        el.appendChild(fallback);
      }

      const statusOverlay = createGarmentStatusOverlay(item, { flatlay: true });
      if (statusOverlay) el.appendChild(statusOverlay);

      if (isSelected) {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className =
          'flatlay-transform-handle btn btn-circle btn-xs btn-primary absolute -bottom-3 -right-3 shadow-md cursor-nwse-resize z-10';
        handle.setAttribute('aria-label', 'Resize and rotate');
        handle.title = 'Drag to resize and rotate';
        handle.innerHTML =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="size-3.5 pointer-events-none"><path fill-rule="evenodd" d="M15.312 11.424a5.5 5.5 0 0 1-9.201 2.466l-.312-.311h2.433a.75.75 0 0 0 0-1.5H3.989a.75.75 0 0 0-.75.75v4.242a.75.75 0 0 0 1.5 0v-2.43l.31.31a7 7 0 0 0 11.712-3.138.75.75 0 0 0-1.449-.39Zm1.23-3.723a.75.75 0 0 0 .219-.53V2.929a.75.75 0 0 0-1.5 0V5.36l-.31-.31A7 7 0 0 0 3.239 8.188a.75.75 0 1 0 1.448.389A5.5 5.5 0 0 1 13.89 6.11l.311.31h-2.432a.75.75 0 0 0 0 1.5h4.243a.75.75 0 0 0 .53-.219Z" clip-rule="evenodd" /></svg>';
        handle.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const rect = canvas.getBoundingClientRect();
          const cx = rect.left + (item.position.x / 1000) * rect.width;
          const cy = rect.top + (item.position.y / 1000) * rect.height;
          const startDist = Math.hypot(e.clientX - cx, e.clientY - cy) || 1;
          const startAngle = Math.atan2(e.clientY - cy, e.clientX - cx);
          dragState = {
            mode: 'transform',
            item,
            el,
            cx,
            cy,
            startDist,
            startAngle,
            startScale: item.scale,
            startRotation: item.rotation,
          };
          handle.setPointerCapture?.(e.pointerId);
        });
        el.appendChild(handle);
      }

      el.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.flatlay-transform-handle')) return;
        e.stopPropagation();
        e.preventDefault();
        if (selectedId !== item.garmentId) {
          selectedId = item.garmentId;
          render();
        }
        const activeEl =
          canvas.querySelector(`.flatlay-item[data-garment-id="${item.garmentId}"]`) || el;
        dragState = {
          mode: 'move',
          item,
          el: activeEl,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startX: item.position.x,
          startY: item.position.y,
        };
        activeEl.setPointerCapture?.(e.pointerId);
      });

      canvas.appendChild(el);
    }

    syncInput();
    updateToolbar();
    renderStrip();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.target === canvas || e.target === emptyState) {
      if (selectedId !== null) {
        selectedId = null;
        render();
      }
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragState) return;
    if (dragState.mode === 'move') {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dx = ((e.clientX - dragState.startClientX) / rect.width) * 1000;
      const dy = ((e.clientY - dragState.startClientY) / rect.height) * 1000;
      dragState.item.position.x = clamp(dragState.startX + dx, 40, 960);
      dragState.item.position.y = clamp(dragState.startY + dy, 40, 960);
      applyItemTransform(dragState.el, dragState.item);
      syncInput();
    } else if (dragState.mode === 'transform') {
      const dist = Math.hypot(e.clientX - dragState.cx, e.clientY - dragState.cy) || 1;
      const angle = Math.atan2(e.clientY - dragState.cy, e.clientX - dragState.cx);
      const scaleRatio = dist / dragState.startDist;
      const deltaDeg = ((angle - dragState.startAngle) * 180) / Math.PI;
      dragState.item.scale = clamp(dragState.startScale * scaleRatio, 0.25, 2.5);
      let rot = dragState.startRotation + deltaDeg;
      while (rot > 180) rot -= 360;
      while (rot < -180) rot += 360;
      dragState.item.rotation = Math.round(rot);
      applyItemTransform(dragState.el, dragState.item);
      syncInput();
    }
  });

  const endDrag = () => {
    if (!dragState) return;
    dragState = null;
    syncInput();
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  function getSelected() {
    return items.find((it) => it.garmentId === selectedId) || null;
  }

  document.getElementById('flatlay-rotate-left')?.addEventListener('click', () => {
    const sel = getSelected();
    if (!sel) return;
    sel.rotation = sel.rotation - 15;
    render();
  });
  document.getElementById('flatlay-rotate-right')?.addEventListener('click', () => {
    const sel = getSelected();
    if (!sel) return;
    sel.rotation = sel.rotation + 15;
    render();
  });
  document.getElementById('flatlay-scale-down')?.addEventListener('click', () => {
    const sel = getSelected();
    if (!sel) return;
    sel.scale = clamp(sel.scale - 0.12, 0.25, 2.5);
    render();
  });
  document.getElementById('flatlay-scale-up')?.addEventListener('click', () => {
    const sel = getSelected();
    if (!sel) return;
    sel.scale = clamp(sel.scale + 0.12, 0.25, 2.5);
    render();
  });
  document.getElementById('flatlay-layer-up')?.addEventListener('click', () => {
    const sel = getSelected();
    if (!sel) return;
    const maxZ = items.reduce((m, it) => Math.max(m, it.zIndex), 10);
    sel.zIndex = Math.min(999, maxZ + 1);
    render();
  });
  document.getElementById('flatlay-layer-down')?.addEventListener('click', () => {
    const sel = getSelected();
    if (!sel) return;
    const minZ = items.reduce((m, it) => Math.min(m, it.zIndex), 20);
    sel.zIndex = Math.max(1, minZ - 1);
    render();
  });
  document.getElementById('flatlay-remove-item')?.addEventListener('click', () => {
    if (selectedId == null) return;
    const idx = items.findIndex((it) => it.garmentId === selectedId);
    if (idx >= 0) items.splice(idx, 1);
    selectedId = null;
    render();
  });

  function addGarment({
    garmentId,
    category,
    name,
    photo,
    archived,
    archiveReason,
    removed,
    removalReason,
  }) {
    const id = Number(garmentId);
    if (!Number.isInteger(id) || id <= 0) return;
    const existing = items.find((it) => it.garmentId === id);
    if (existing) {
      selectedId = existing.garmentId;
      render();
      return;
    }
    const transform = getSmartTransform(category || 'other', items);
    items.push({
      garmentId: id,
      category: category || 'other',
      name: name || `Garment #${id}`,
      photo: photo || null,
      archived: Boolean(archived),
      archiveReason: archiveReason ?? null,
      removed: Boolean(removed),
      removalReason: removalReason ?? null,
      ...transform,
    });
    selectedId = id;
    render();
  }

  document.addEventListener('flatlay:add-garment', (e) => {
    if (e.detail) addGarment(e.detail);
  });

  render();
  return { addGarment };
}
