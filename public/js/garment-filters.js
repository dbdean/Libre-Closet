const LIMIT = 12;

function applyFilterBtnVisual(btn, state) {
  btn.dataset.filterState = state;
  const textEl = btn.querySelector('[data-label-text]');
  const activeClasses = (btn.dataset.activeClass || '').split(' ').filter(Boolean);
  btn.classList.remove('badge-outline', ...activeClasses);
  if (state === 'include') {
    btn.classList.add(...activeClasses);
    textEl?.classList.remove('line-through');
  } else if (state === 'exclude') {
    btn.classList.add(...activeClasses);
    textEl?.classList.add('line-through');
  } else {
    btn.classList.add('badge-outline');
    textEl?.classList.remove('line-through');
  }
}

export function initGarmentFilters({
  formId = 'search-form',
  openBtnId = 'open-filter-modal-btn',
  archivedInputId = 'active-archived',
  archiveReasonInputId = 'active-archive-reason',
  removedInputId = 'active-removed',
  removalReasonInputId = 'active-removal-reason',
  chipsContainerId = null,
  activeFilterKeys = {},
  initialAvailableFilters = null,
  onApply = null,
  onClear = null,
} = {}) {
  const form = document.getElementById(formId);
  const modal = document.getElementById('filter-modal');
  if (!form || !modal) return;

  let filterAbortController = null;

  function applyAvailableFilters(data) {
    if (!data) return;
    const categorySet = new Set(data.categories || []);
    const colorSet = new Set(data.colors || []);
    const sizeSet = new Set(data.sizes || []);

    modal.querySelectorAll('button[data-filter-field]').forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      const field = btn.dataset.filterField;
      const val = btn.dataset.filterValue || '';
      let available = state !== 'off';
      if (!available) {
        if (field === 'category') available = categorySet.has(val);
        else if (field === 'color') {
          available = val === '__none__' ? Boolean(data.hasNoColor) : colorSet.has(val);
        } else if (field === 'size') {
          available = val === '__none__' ? Boolean(data.hasNoSize) : sizeSet.has(val);
        }
      }
      btn.dataset.filterUnavailable = available ? '0' : '1';
      btn.classList.toggle('!hidden', !available);
    });

    modal.querySelectorAll('[data-filter-group]').forEach((group) => {
      const list = group.querySelector('[data-filter-list]');
      list?._syncCollapsible?.();
      const anyAvailable = Array.from(group.querySelectorAll('[data-filter-item]')).some(
        (el) => el.dataset.filterUnavailable !== '1',
      );
      group.classList.toggle('hidden', !anyAvailable);
    });

    const tagSet = new Set(data.availableTags || []);
    const noneTagNsSet = new Set(data.noneTagNamespaces || []);
    modal.querySelectorAll("button[data-tag-input-name='modal-tag']").forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      const val = btn.dataset.tagValue || '';
      let available = state !== 'off';
      if (!available) {
        if (val === '__none__') {
          available = noneTagNsSet.has('__other__');
        } else if (val.endsWith(':__none__')) {
          available = noneTagNsSet.has(val.slice(0, -':__none__'.length));
        } else {
          available = tagSet.has(val);
        }
      }
      btn.dataset.filterUnavailable = available ? '0' : '1';
      btn.classList.toggle('!hidden', !available);
    });

    modal.querySelectorAll('[data-tag-filter-group]').forEach((group) => {
      const list = group.querySelector('[data-tag-filter-list]');
      list?._syncCollapsible?.();
      const anyAvailable = Array.from(group.querySelectorAll('[data-tag-filter-item]')).some(
        (el) => el.dataset.filterUnavailable !== '1',
      );
      group.classList.toggle('hidden', !anyAvailable);
    });

    const reasonSet = new Set(data.archiveReasons || []);
    modal.querySelectorAll("input[name='modal-archive-reason']").forEach((radio) => {
      const available = radio.checked || reasonSet.has(radio.value);
      radio.closest('label')?.classList.toggle('!hidden', !available);
    });

    const removalReasonSet = new Set(data.removalReasons || []);
    modal.querySelectorAll("input[name='modal-removal-reason']").forEach((radio) => {
      const available = radio.checked || removalReasonSet.has(radio.value);
      radio.closest('label')?.classList.toggle('!hidden', !available);
    });
  }

  async function refreshAvailableFilters() {
    filterAbortController?.abort();
    filterAbortController = new AbortController();
    const params = new URLSearchParams();
    const keyword = form.querySelector('input[name="keyword"]')?.value?.trim();
    if (keyword) params.set('keyword', keyword);
    const ownerId = form.querySelector('input[name="ownerId"]')?.value;
    if (ownerId) params.set('ownerId', ownerId);
    const checkedReason = modal.querySelector("input[name='modal-archive-reason']:checked")?.value;
    if (checkedReason) {
      params.set('archived', 'true');
      params.set('archiveReason', checkedReason);
    } else if (modal.querySelector("input[name='modal-archived']:checked")) {
      params.set('archived', 'true');
    }
    const checkedRemovalReason = modal.querySelector("input[name='modal-removal-reason']:checked")?.value;
    if (checkedRemovalReason) {
      params.set('removed', 'true');
      params.set('removalReason', checkedRemovalReason);
    } else if (modal.querySelector("input[name='modal-removed']:checked")) {
      params.set('removed', 'true');
    }
    modal.querySelectorAll('button[data-filter-field]').forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      if (state === 'off') return;
      const val = btn.dataset.filterValue || '';
      params.append(btn.dataset.filterField, state === 'exclude' ? `!${val}` : val);
    });
    modal.querySelectorAll("button[data-tag-input-name='modal-tag']").forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      if (state === 'off') return;
      const val = btn.dataset.tagValue || '';
      params.append('tag', state === 'exclude' ? `!${val}` : val);
    });
    try {
      const res = await fetch(`/wardrobe/filters?${params.toString()}`, {
        signal: filterAbortController.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return;
      const data = await res.json();
      applyAvailableFilters(data);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.error('Failed to refresh available filters:', err);
      }
    }
  }
  window.__refreshAvailableFilters = refreshAvailableFilters;

  function syncFormInputs(apply) {
    form.querySelectorAll('.active-filter-input, .active-tag-input').forEach((el) => el.remove());
    const archivedInput = document.getElementById(archivedInputId);
    const archiveReasonInput = document.getElementById(archiveReasonInputId);
    const removedInput = document.getElementById(removedInputId);
    const removalReasonInput = document.getElementById(removalReasonInputId);

    if (!apply) {
      if (archivedInput) archivedInput.value = '';
      if (archiveReasonInput) archiveReasonInput.value = '';
      if (removedInput) removedInput.value = '';
      if (removalReasonInput) removalReasonInput.value = '';
      return;
    }

    const checkedReason = modal.querySelector("input[name='modal-archive-reason']:checked")?.value || '';
    const isArchived = checkedReason
      ? 'true'
      : modal.querySelector("input[name='modal-archived']:checked")
        ? 'true'
        : '';
    if (archivedInput) archivedInput.value = isArchived;
    if (archiveReasonInput) archiveReasonInput.value = checkedReason;

    const checkedRemovalReason = modal.querySelector("input[name='modal-removal-reason']:checked")?.value || '';
    const isRemoved = checkedRemovalReason
      ? 'true'
      : modal.querySelector("input[name='modal-removed']:checked")
        ? 'true'
        : '';
    if (removedInput) removedInput.value = isRemoved;
    if (removalReasonInput) removalReasonInput.value = checkedRemovalReason;

    modal.querySelectorAll('button[data-filter-field]').forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      if (state === 'off') return;
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = btn.dataset.filterField;
      input.value = state === 'exclude' ? `!${btn.dataset.filterValue}` : btn.dataset.filterValue;
      input.className = 'active-filter-input';
      form.appendChild(input);
    });

    modal.querySelectorAll("button[data-tag-input-name='modal-tag']").forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      if (state === 'off') return;
      const val = btn.dataset.tagValue || '';
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'tag';
      input.value = state === 'exclude' ? `!${val}` : val;
      input.className = 'active-tag-input';
      form.appendChild(input);
    });
  }

  function renderActiveChips() {
    if (!chipsContainerId) return;
    const container = document.getElementById(chipsContainerId);
    if (!container) return;
    container.innerHTML = '';

    const createChip = (label, badgeClass, negated, onRemove) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `badge ${badgeClass} badge-sm gap-1 cursor-pointer`;
      if (negated) {
        const s = document.createElement('s');
        s.textContent = label;
        chip.appendChild(s);
      } else {
        chip.appendChild(document.createTextNode(label));
      }
      chip.appendChild(document.createTextNode(' \u00d7'));
      chip.addEventListener('click', onRemove);
      container.appendChild(chip);
    };

    const submitAfterRemove = () => {
      syncFormInputs(true);
      renderActiveChips();
      if (onApply) onApply();
      else form.submit();
    };

    modal.querySelectorAll('button[data-filter-field]').forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      if (state === 'off') return;
      const field = btn.dataset.filterField;
      const val = btn.dataset.filterValue || '';
      const rawLabel = btn.querySelector('[data-label-text]')?.textContent?.trim() || val;
      const label =
        field === 'color' && val === '__none__'
          ? 'color: None'
          : field === 'size' && val === '__none__'
            ? 'size: None'
            : rawLabel;
      const badgeClass =
        field === 'category'
          ? 'badge-primary capitalize'
          : field === 'color'
            ? 'badge-secondary capitalize'
            : 'badge-accent';
      createChip(label, badgeClass, state === 'exclude', () => {
        applyFilterBtnVisual(btn, 'off');
        submitAfterRemove();
      });
    });

    const checkedReason = modal.querySelector("input[name='modal-archive-reason']:checked");
    const archivedCb = modal.querySelector("input[name='modal-archived']:checked");
    if (checkedReason) {
      const reasonLabel =
        checkedReason.closest('label')?.querySelector('span')?.textContent?.trim() ||
        checkedReason.value;
      createChip(reasonLabel, 'badge-warning', false, () => {
        checkedReason.checked = false;
        const cb = modal.querySelector("input[name='modal-archived']");
        if (cb) cb.checked = false;
        submitAfterRemove();
      });
    } else if (archivedCb) {
      createChip('Archived', 'badge-warning', false, () => {
        archivedCb.checked = false;
        submitAfterRemove();
      });
    }

    const checkedRemovalReason = modal.querySelector("input[name='modal-removal-reason']:checked");
    const removedCb = modal.querySelector("input[name='modal-removed']:checked");
    if (checkedRemovalReason) {
      const reasonLabel =
        checkedRemovalReason.closest('label')?.querySelector('span')?.textContent?.trim() ||
        checkedRemovalReason.value;
      createChip(reasonLabel, 'badge-neutral', false, () => {
        checkedRemovalReason.checked = false;
        const cb = modal.querySelector("input[name='modal-removed']");
        if (cb) cb.checked = false;
        submitAfterRemove();
      });
    } else if (removedCb) {
      createChip('Removed', 'badge-neutral', false, () => {
        removedCb.checked = false;
        submitAfterRemove();
      });
    }

    modal.querySelectorAll("button[data-tag-input-name='modal-tag']").forEach((btn) => {
      const state = btn.dataset.filterState || 'off';
      if (state === 'off') return;
      const label = btn.dataset.tagLabel || btn.dataset.tagValue || '';
      createChip(label, 'badge-primary', state === 'exclude', () => {
        btn.dataset.filterState = 'off';
        btn.classList.remove(
          'badge-primary',
          'bg-primary',
          'text-primary-content',
          'border-primary',
        );
        btn.classList.add('badge-outline');
        btn.querySelector('[data-label-text]')?.classList.remove('line-through');
        submitAfterRemove();
      });
    });
  }

  modal.querySelectorAll('button[data-filter-field]').forEach((btn) => {
    const field = btn.dataset.filterField;
    const val = btn.dataset.filterValue || '';
    const keys = new Set(activeFilterKeys[field] || []);
    if (keys.has(`!${val}`)) {
      applyFilterBtnVisual(btn, 'exclude');
    } else if (keys.has(val)) {
      applyFilterBtnVisual(btn, 'include');
    } else {
      applyFilterBtnVisual(btn, 'off');
    }
    if (!btn.dataset.cycleBound) {
      btn.dataset.cycleBound = '1';
      btn.addEventListener('click', () => {
        const cur = btn.dataset.filterState || 'off';
        const next = cur === 'off' ? 'include' : cur === 'include' ? 'exclude' : 'off';
        if (next === 'include') {
          modal.querySelectorAll(`button[data-filter-field='${field}']`).forEach((other) => {
            if (other !== btn && other.dataset.filterState === 'include') {
              applyFilterBtnVisual(other, 'off');
            }
          });
        }
        applyFilterBtnVisual(btn, next);
        refreshAvailableFilters();
      });
    }
  });

  const archivedCheckbox = modal.querySelector("input[name='modal-archived']");
  if (archivedCheckbox && !archivedCheckbox.dataset.filterBound) {
    archivedCheckbox.dataset.filterBound = '1';
    archivedCheckbox.addEventListener('change', refreshAvailableFilters);
  }

  modal.querySelectorAll("input[name='modal-archive-reason']").forEach((radio) => {
    if (!radio.dataset.filterBound) {
      radio.dataset.filterBound = '1';
      radio.addEventListener('change', refreshAvailableFilters);
    }
  });

  const removedCheckbox = modal.querySelector("input[name='modal-removed']");
  if (removedCheckbox && !removedCheckbox.dataset.filterBound) {
    removedCheckbox.dataset.filterBound = '1';
    removedCheckbox.addEventListener('change', refreshAvailableFilters);
  }

  modal.querySelectorAll("input[name='modal-removal-reason']").forEach((radio) => {
    if (!radio.dataset.filterBound) {
      radio.dataset.filterBound = '1';
      radio.addEventListener('change', refreshAvailableFilters);
    }
  });

  const openFilterBtn = document.getElementById(openBtnId);
  if (openFilterBtn && !openFilterBtn.dataset.filterBound) {
    openFilterBtn.dataset.filterBound = '1';
    openFilterBtn.addEventListener('click', refreshAvailableFilters);
  }

  modal.querySelectorAll('[data-filter-group]').forEach((group) => {
    const list = group.querySelector('[data-filter-list]');
    if (!list || list.dataset.collapsibleInit) return;
    list.dataset.collapsibleInit = '1';

    const items = Array.from(list.querySelectorAll('[data-filter-item]'));
    if (items.length <= LIMIT) return;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'badge badge-ghost cursor-pointer select-none';

    let expanded = false;
    const sync = () => {
      const available = items.filter((el) => el.dataset.filterUnavailable !== '1');
      if (available.length <= LIMIT) {
        available.forEach((el) => {
          el.classList.remove('hidden');
          list.appendChild(el);
        });
        toggleBtn.classList.add('hidden');
        list.appendChild(toggleBtn);
        return;
      }
      toggleBtn.classList.remove('hidden');
      if (expanded) {
        available.forEach((el) => {
          el.classList.remove('hidden');
          list.appendChild(el);
        });
        toggleBtn.textContent = 'Show less';
        list.appendChild(toggleBtn);
        return;
      }
      const extraActive = available
        .slice(LIMIT)
        .filter((el) => (el.dataset.filterState || 'off') !== 'off');
      const headCount = Math.max(0, LIMIT - extraActive.length);
      const visible = [...available.slice(0, headCount), ...extraActive];
      const visibleSet = new Set(visible);
      const hidden = available.filter((el) => !visibleSet.has(el));
      visible.forEach((el) => {
        el.classList.remove('hidden');
        list.appendChild(el);
      });
      hidden.forEach((el) => {
        el.classList.add('hidden');
        list.appendChild(el);
      });
      toggleBtn.textContent = `\u2026 (+${hidden.length})`;
      list.appendChild(toggleBtn);
    };

    list._syncCollapsible = sync;
    toggleBtn.addEventListener('click', () => {
      expanded = !expanded;
      sync();
    });
    sync();
  });

  const clearBtn = document.getElementById('filter-modal-clear-btn');
  if (clearBtn && !clearBtn.dataset.filterBound) {
    clearBtn.dataset.filterBound = '1';
    clearBtn.addEventListener('click', () => {
      modal.querySelectorAll("input[name='modal-archived'], input[name='modal-archive-reason'], input[name='modal-removed'], input[name='modal-removal-reason']").forEach((el) => {
        el.checked = false;
      });
      window.__resetTagFilterStates?.('modal-tag');
      modal.querySelectorAll('button[data-filter-field]').forEach((btn) => {
        applyFilterBtnVisual(btn, 'off');
      });
      syncFormInputs(false);
      onClear?.();
      renderActiveChips();
      modal.close();
      if (onApply) onApply();
      else form.submit();
    });
  }

  const applyBtn = document.getElementById('filter-modal-apply-btn');
  if (applyBtn && !applyBtn.dataset.filterBound) {
    applyBtn.dataset.filterBound = '1';
    applyBtn.addEventListener('click', () => {
      syncFormInputs(true);
      renderActiveChips();
      modal.close();
      if (onApply) onApply();
      else form.submit();
    });
  }

  if (initialAvailableFilters) {
    applyAvailableFilters(initialAvailableFilters);
  }
  renderActiveChips();
}
