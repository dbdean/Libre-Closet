import {
  DEFAULT_LOGGED_IN_ROUTE,
  resolveLastRouteCookie,
} from './last-route.util';

describe('resolveLastRouteCookie', () => {
  it('defaults to /wardrobe when missing or invalid', () => {
    expect(resolveLastRouteCookie(undefined)).toBe(DEFAULT_LOGGED_IN_ROUTE);
    expect(resolveLastRouteCookie('')).toBe(DEFAULT_LOGGED_IN_ROUTE);
    expect(resolveLastRouteCookie('/')).toBe(DEFAULT_LOGGED_IN_ROUTE);
    expect(resolveLastRouteCookie('//evil.example/outfits')).toBe(
      DEFAULT_LOGGED_IN_ROUTE,
    );
    expect(resolveLastRouteCookie('https://evil.example/outfits')).toBe(
      DEFAULT_LOGGED_IN_ROUTE,
    );
    expect(resolveLastRouteCookie('/\\evil.example')).toBe(
      DEFAULT_LOGGED_IN_ROUTE,
    );
    expect(resolveLastRouteCookie('/auth/login')).toBe(DEFAULT_LOGGED_IN_ROUTE);
    expect(resolveLastRouteCookie('/auth/logout')).toBe(
      DEFAULT_LOGGED_IN_ROUTE,
    );
    expect(resolveLastRouteCookie('/wardrobe/filters')).toBe(
      DEFAULT_LOGGED_IN_ROUTE,
    );
    expect(resolveLastRouteCookie('/outfits/row-fragment')).toBe(
      DEFAULT_LOGGED_IN_ROUTE,
    );
  });

  it('returns valid app routes with query strings preserved', () => {
    expect(resolveLastRouteCookie('/outfits')).toBe('/outfits');
    expect(resolveLastRouteCookie('/outfits?sort=most_worn')).toBe(
      '/outfits?sort=most_worn',
    );
    expect(resolveLastRouteCookie('/outfits/42')).toBe('/outfits/42');
    expect(resolveLastRouteCookie('/calendar?week=2027-01-04')).toBe(
      '/calendar?week=2027-01-04',
    );
    expect(resolveLastRouteCookie('/wardrobe/15?tab=outfits')).toBe(
      '/wardrobe/15?tab=outfits',
    );
    expect(resolveLastRouteCookie('/auth/profile')).toBe('/auth/profile');
  });
});
