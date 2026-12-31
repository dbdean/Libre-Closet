import type { SearchGarmentDto } from './dto/search-garment.dto';

export const WARDROBE_PREFS_COOKIE = 'lc_wardrobe_prefs';

const FILTER_KEYS = [
  'keyword',
  'category',
  'color',
  'size',
  'archived',
] as const;

export interface SavedWardrobeFilters {
  keyword?: string;
  category?: string;
  color?: string;
  size?: string;
  archived?: string;
}

export interface WardrobePrefs {
  filters?: Record<string, SavedWardrobeFilters>;
}

/** Parses the JSON-encoded wardrobe preferences cookie, returning `{}` on invalid input. */
export function parseWardrobePrefsCookie(raw?: string): WardrobePrefs {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as WardrobePrefs;
    }
  } catch {
    // Ignore malformed cookie
  }
  return {};
}

function hasActiveSavedFilters(saved?: SavedWardrobeFilters): boolean {
  if (!saved || typeof saved !== 'object') return false;
  return FILTER_KEYS.some(
    (key) => typeof saved[key] === 'string' && Boolean(saved[key]),
  );
}

/**
 * Returns a `/wardrobe?...` redirect URL when the incoming request omits filter
 * parameters that are saved in the `lc_wardrobe_prefs` cookie, or `null` when
 * the request already specifies filter keys or no saved filters apply.
 */
export function buildWardrobePrefsRedirectUrl(
  query: SearchGarmentDto,
  ownerId: string | undefined,
  rawCookie: string | undefined,
): string | null {
  const hasAnyFilterKey = FILTER_KEYS.some((k) =>
    Object.prototype.hasOwnProperty.call(query, k),
  );
  if (hasAnyFilterKey) {
    return null;
  }

  const prefs = parseWardrobePrefsCookie(rawCookie);
  const ownerScope = ownerId || 'self';
  const savedFilters = prefs.filters?.[ownerScope];
  if (!hasActiveSavedFilters(savedFilters)) {
    return null;
  }

  const params = new URLSearchParams();
  if (ownerId) {
    params.set('ownerId', ownerId);
  }
  for (const key of FILTER_KEYS) {
    const val = savedFilters?.[key];
    if (typeof val === 'string' && val) {
      params.set(key, val);
    }
  }

  return `/wardrobe?${params.toString()}`;
}
