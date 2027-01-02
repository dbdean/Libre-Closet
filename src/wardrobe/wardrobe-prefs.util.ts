import type { GarmentSort, SearchGarmentDto } from './dto/search-garment.dto';

export const WARDROBE_PREFS_COOKIE = 'lc_wardrobe_prefs';
export const DEFAULT_WARDROBE_SORT: GarmentSort = 'acquired_desc';

const VALID_SORTS = new Set<string>([
  'acquired_desc',
  'acquired_asc',
  'most_worn',
  'least_worn',
  'last_worn_desc',
  'last_worn_asc',
  'cost_desc',
  'cost_asc',
  'cpw_desc',
  'cpw_asc',
  'name_asc',
  'name_desc',
  'brand_asc',
  'category',
]);

const SCALAR_FILTER_KEYS = [
  'keyword',
  'archived',
  'archiveReason',
  'removed',
  'removalReason',
] as const;
const ARRAY_FILTER_KEYS = ['category', 'color', 'size', 'tag'] as const;
const FILTER_KEYS = [...SCALAR_FILTER_KEYS, ...ARRAY_FILTER_KEYS] as const;

export interface SavedWardrobeFilters {
  keyword?: string;
  archived?: string;
  archiveReason?: string;
  removed?: string;
  removalReason?: string;
  category?: string[];
  color?: string[];
  size?: string[];
  tag?: string[];
}

export interface WardrobePrefs {
  sort?: string;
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
  for (const key of SCALAR_FILTER_KEYS) {
    if (typeof saved[key] === 'string' && saved[key]) return true;
  }
  for (const key of ARRAY_FILTER_KEYS) {
    const val = saved[key];
    if (Array.isArray(val) && val.some((v) => typeof v === 'string' && v)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns a `/wardrobe?...` redirect URL when the incoming request omits sort
 * or filter parameters that are saved in the `lc_wardrobe_prefs` cookie, or
 * `null` when the request already specifies them or only defaults apply.
 */
export function buildWardrobePrefsRedirectUrl(
  query: SearchGarmentDto,
  ownerId: string | undefined,
  rawCookie: string | undefined,
): string | null {
  const prefs = parseWardrobePrefsCookie(rawCookie);
  const ownerScope = ownerId || 'self';

  const hasSort = typeof query.sort === 'string' && VALID_SORTS.has(query.sort);
  const savedSort =
    typeof prefs.sort === 'string' && VALID_SORTS.has(prefs.sort)
      ? prefs.sort
      : undefined;
  const needsSortRedirect =
    !hasSort && Boolean(savedSort) && savedSort !== DEFAULT_WARDROBE_SORT;

  const hasAnyFilterKey = FILTER_KEYS.some((k) =>
    Object.prototype.hasOwnProperty.call(query, k),
  );
  const savedFilters = prefs.filters?.[ownerScope];
  const needsFilterRedirect =
    !hasAnyFilterKey && hasActiveSavedFilters(savedFilters);

  if (!needsSortRedirect && !needsFilterRedirect) {
    return null;
  }

  const params = new URLSearchParams();
  if (ownerId) {
    params.set('ownerId', ownerId);
  }

  const effectiveSort = hasSort ? query.sort : savedSort;
  if (effectiveSort) {
    params.set('sort', effectiveSort);
  }

  if (hasAnyFilterKey) {
    for (const key of SCALAR_FILTER_KEYS) {
      const val = query[key];
      if (typeof val === 'string' && val) {
        params.set(key, val);
      }
    }
    for (const key of ARRAY_FILTER_KEYS) {
      const raw = query[key];
      const vals = Array.isArray(raw) ? raw : raw ? [raw] : [];
      for (const v of vals) {
        if (typeof v === 'string' && v) {
          params.append(key, v);
        }
      }
    }
  } else if (savedFilters) {
    for (const key of SCALAR_FILTER_KEYS) {
      const val = savedFilters[key];
      if (typeof val === 'string' && val) {
        params.set(key, val);
      }
    }
    for (const key of ARRAY_FILTER_KEYS) {
      const raw = savedFilters[key];
      const vals = Array.isArray(raw) ? raw : typeof raw === 'string' && raw ? [raw] : [];
      for (const v of vals) {
        if (typeof v === 'string' && v) {
          params.append(key, v);
        }
      }
    }
  }

  return `/wardrobe?${params.toString()}`;
}
