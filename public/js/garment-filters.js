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
    modal.querySelectorAll("button[data-reason-field='archiveReason']").forEach((btn) => {
      const available = btn.dataset.filterState === 'include' || reasonSet.has(btn.dataset.reasonValue);
      btn.classList.toggle('!hidden', !available);
    });

    const removalReasonSet = new Set(data.removalReasons || []);
    modal.querySelectorAll("button[data-reason-field='removalReason']").forEach((btn) => {
      const available = btn.dataset.filterState === 'include' || removalReasonSet.has(btn.dataset.reasonValue);
      btn.classList.toggle('!hidden', !available);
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
    const archivedBtn = modal.querySelector("button[data-status-field='archived']");
    const archivedState = archivedBtn?.dataset.statusState || 'exclude';
    const activeArchiveReason = modal.querySelector("button[data-reason-field='archiveReason'][data-filter-state='include']")?.dataset.reasonValue || '';
    if (activeArchiveReason) {
      params.set('archived', 'true');
      params.set('archiveReason', activeArchiveReason);
    } else if (archivedState === 'include') {
      params.set('archived', 'true');
    } else if (archivedState === 'off') {
      params.set('archived', 'all');
    }

    const removedBtn = modal.querySelector("button[data-status-field='removed']");
    const removedState = removedBtn?.dataset.statusState || 'exclude';
    const activeRemovalReason = modal.querySelector("button[data-reason-field='removalReason'][data-filter-state='include']")?.dataset.reasonValue || '';
    if (activeRemovalReason) {
      params.set('removed', 'true');
      params.set('removalReason', activeRemovalReason);
    } else if (removedState === 'include') {
      params.set('removed', 'true');
    } else if (removedState === 'off') {
      params.set('removed', 'all');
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

    const activeArchiveReasonBtn = modal.querySelector("button[data-reason-field='archiveReason'][data-filter-state='include']");
    const archivedBtn = modal.querySelector("button[data-status-field='archived']");
    const archivedState = archivedBtn?.dataset.statusState || 'exclude';
    const checkedReason = activeArchiveReasonBtn?.dataset.reasonValue || '';
    const isArchived = checkedReason
      ? 'true'
      : archivedState === 'include'
        ? 'true'
        : archivedState === 'off'
          ? 'all'
          : '';
    if (archivedInput) archivedInput.value = isArchived;
    if (archiveReasonInput) archiveReasonInput.value = checkedReason;

    const activeRemovalReasonBtn = modal.querySelector("button[data-reason-field='removalReason'][data-filter-state='include']");
    const removedBtn = modal.querySelector("button[data-status-field='removed']");
    const removedState = removedBtn?.dataset.statusState || 'exclude';
    const checkedRemovalReason = activeRemovalReasonBtn?.dataset.reasonValue || '';
    const isRemoved = checkedRemovalReason
      ? 'true'
      : removedState === 'include'
        ? 'true'
        : removedState === 'off'
          ? 'all'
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

    const activeArchiveReasonBtn = modal.querySelector("button[data-reason-field='archiveReason'][data-filter-state='include']");
    const archivedBtn = modal.querySelector("button[data-status-field='archived']");
    const archivedState = archivedBtn?.dataset.statusState || 'exclude';
    if (activeArchiveReasonBtn) {
      const reasonLabel = activeArchiveReasonBtn.querySelector('[data-label-text]')?.textContent?.trim() || activeArchiveReasonBtn.dataset.reasonValue;
      createChip(reasonLabel, 'badge-info', false, () => {
        applyFilterBtnVisual(activeArchiveReasonBtn, 'off');
        if (archivedBtn) applyStatusBtnVisual(archivedBtn, 'exclude');
        submitAfterRemove();
      });
    } else if (archivedState === 'include' || archivedState === 'off') {
      const label = archivedState === 'off' ? 'Including Archived' : 'Archived';
      createChip(label, 'badge-info', false, () => {
        if (archivedBtn) applyStatusBtnVisual(archivedBtn, 'exclude');
        submitAfterRemove();
      });
    }

    const activeRemovalReasonBtn = modal.querySelector("button[data-reason-field='removalReason'][data-filter-state='include']");
    const removedBtn = modal.querySelector("button[data-status-field='removed']");
    const removedState = removedBtn?.dataset.statusState || 'exclude';
    if (activeRemovalReasonBtn) {
      const reasonLabel = activeRemovalReasonBtn.querySelector('[data-label-text]')?.textContent?.trim() || activeRemovalReasonBtn.dataset.reasonValue;
      createChip(reasonLabel, 'badge-error', false, () => {
        applyFilterBtnVisual(activeRemovalReasonBtn, 'off');
        if (removedBtn) applyStatusBtnVisual(removedBtn, 'exclude');
        submitAfterRemove();
      });
    } else if (removedState === 'include' || removedState === 'off') {
      const label = removedState === 'off' ? 'Including Removed' : 'Removed';
      createChip(label, 'badge-error', false, () => {
        if (removedBtn) applyStatusBtnVisual(removedBtn, 'exclude');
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

  function applyStatusBtnVisual(btn, state) {
    btn.dataset.statusState = state;
    applyFilterBtnVisual(btn, state);
  }

  const archivedInputVal = document.getElementById(archivedInputId)?.value || '';
  const archiveReasonVal = document.getElementById(archiveReasonInputId)?.value || '';
  const removedInputVal = document.getElementById(removedInputId)?.value || '';
  const removalReasonVal = document.getElementById(removalReasonInputId)?.value || '';

  modal.querySelectorAll('button[data-status-field]').forEach((btn) => {
    const field = btn.dataset.statusField;
    const val = field === 'archived' ? archivedInputVal : removedInputVal;
    const initialState = val === 'true' ? 'include' : val === 'all' ? 'off' : 'exclude';
    applyStatusBtnVisual(btn, initialState);

    if (!btn.dataset.statusBound) {
      btn.dataset.statusBound = '1';
      btn.addEventListener('click', () => {
        const cur = btn.dataset.statusState || 'exclude';
        const next = cur === 'exclude' ? 'off' : cur === 'off' ? 'include' : 'exclude';
        applyStatusBtnVisual(btn, next);
        if (next === 'exclude') {
          const reasonField = field === 'archived' ? 'archiveReason' : 'removalReason';
          modal.querySelectorAll(`button[data-reason-field='${reasonField}']`).forEach((rBtn) => {
            applyFilterBtnVisual(rBtn, 'off');
          });
        }
        refreshAvailableFilters();
      });
    }
  });

  modal.querySelectorAll('button[data-reason-field]').forEach((btn) => {
    const field = btn.dataset.reasonField;
    const val = btn.dataset.reasonValue || '';
    const activeVal = field === 'archiveReason' ? archiveReasonVal : removalReasonVal;
    applyFilterBtnVisual(btn, activeVal === val ? 'include' : 'off');

    if (!btn.dataset.reasonBound) {
      btn.dataset.reasonBound = '1';
      btn.addEventListener('click', () => {
        const cur = btn.dataset.filterState || 'off';
        const next = cur === 'include' ? 'off' : 'include';
        modal.querySelectorAll(`button[data-reason-field='${field}']`).forEach((other) => {
          applyFilterBtnVisual(other, 'off');
        });
        applyFilterBtnVisual(btn, next);
        const statusField = field === 'archiveReason' ? 'archived' : 'removed';
        const statusBtn = modal.querySelector(`button[data-status-field='${statusField}']`);
        if (statusBtn) {
          applyStatusBtnVisual(statusBtn, next === 'include' ? 'include' : 'exclude');
        }
        refreshAvailableFilters();
      });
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
      modal.querySelectorAll('button[data-status-field]').forEach((btn) => {
        applyStatusBtnVisual(btn, 'exclude');
      });
      modal.querySelectorAll('button[data-reason-field]').forEach((btn) => {
        applyFilterBtnVisual(btn, 'off');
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
