export const LAST_ROUTE_COOKIE = 'lc_last_route';
export const DEFAULT_LOGGED_IN_ROUTE = '/wardrobe';

const ALLOWED_LAST_ROUTE_PREFIXES = [
  '/wardrobe',
  '/outfits',
  '/calendar',
  '/wardrobe-share',
  '/auth/profile',
  '/auth/update-email',
];

const DISALLOWED_LAST_ROUTE_PATHS = new Set([
  '/wardrobe/filters',
  '/outfits/row-fragment',
  '/outfits/garment-picker',
  '/outfits/wardrobe-index',
  '/calendar/weather',
]);

/**
 * Validates the `lc_last_route` cookie value and returns a safe internal
 * redirect path, falling back to `/wardrobe` when missing or invalid.
 */
export function resolveLastRouteCookie(raw?: string): string {
  if (typeof raw !== 'string') return DEFAULT_LOGGED_IN_ROUTE;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return DEFAULT_LOGGED_IN_ROUTE;
  }

  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.origin !== 'http://localhost') {
      return DEFAULT_LOGGED_IN_ROUTE;
    }
    const { pathname, search } = parsed;
    if (DISALLOWED_LAST_ROUTE_PATHS.has(pathname)) {
      return DEFAULT_LOGGED_IN_ROUTE;
    }
    const isAllowed = ALLOWED_LAST_ROUTE_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
    if (!isAllowed) {
      return DEFAULT_LOGGED_IN_ROUTE;
    }
    return `${pathname}${search}`;
  } catch {
    return DEFAULT_LOGGED_IN_ROUTE;
  }
}
