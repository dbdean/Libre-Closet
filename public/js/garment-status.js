const SVG_NS = 'http://www.w3.org/2000/svg';
const REMOVAL_REASONS = new Set([
  'sold',
  'given_away',
  'donated',
  'disposed',
  'lost',
  'repurposed',
]);
const ARCHIVE_REASONS = new Set(['lent_out', 'wishlist', 'in_repair']);

export function garmentImageStatusClass(item) {
  if (item?.removed) return 'garment-removed-img';
  if (item?.archived) return 'garment-archived-img';
  return '';
}

export function garmentStatusIconId(item) {
  if (item?.removed) {
    const reason = item.removalReason;
    return REMOVAL_REASONS.has(reason)
      ? `garment-status-icon-${reason}`
      : 'garment-status-icon-default-removed';
  }
  if (item?.archived) {
    const reason = item.archiveReason;
    return ARCHIVE_REASONS.has(reason)
      ? `garment-status-icon-${reason}`
      : 'garment-status-icon-default-archived';
  }
  return null;
}

export function createGarmentStatusOverlay(item, { flatlay = false, size = 'sm' } = {}) {
  const isRemoved = Boolean(item?.removed);
  const isArchived = Boolean(item?.archived);
  if (!isRemoved && !isArchived) return null;

  const overlay = document.createElement('div');
  const overlayClasses = ['garment-status-overlay'];
  if (flatlay) overlayClasses.push('garment-status-overlay--flatlay');
  else if (size === 'lg') overlayClasses.push('garment-status-overlay--lg');
  overlay.className = overlayClasses.join(' ');

  const badge = document.createElement('span');
  const badgeClasses = [
    'garment-status-badge',
    isRemoved ? 'garment-status-badge--removed' : 'garment-status-badge--archived',
  ];
  if (size === 'lg') badgeClasses.push('garment-status-badge--lg');
  if (flatlay) badgeClasses.push('garment-status-badge--flatlay');
  badge.className = badgeClasses.join(' ');

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute(
    'class',
    size === 'lg' ? 'garment-status-icon garment-status-icon--lg' : 'garment-status-icon',
  );

  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${garmentStatusIconId(item)}`);
  svg.appendChild(use);

  badge.appendChild(svg);
  overlay.appendChild(badge);
  return overlay;
}
