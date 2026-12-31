import {
  buildWardrobePrefsRedirectUrl,
  parseWardrobePrefsCookie,
} from './wardrobe-prefs.util';

describe('wardrobe-prefs.util', () => {
  describe('parseWardrobePrefsCookie', () => {
    it('returns empty object for missing or invalid JSON', () => {
      expect(parseWardrobePrefsCookie(undefined)).toEqual({});
      expect(parseWardrobePrefsCookie('')).toEqual({});
      expect(parseWardrobePrefsCookie('not-json')).toEqual({});
      expect(parseWardrobePrefsCookie('[]')).toEqual({});
    });

    it('parses valid JSON object', () => {
      expect(
        parseWardrobePrefsCookie(
          JSON.stringify({ sort: 'most_worn', filters: { self: { category: ['tops'] } } }),
        ),
      ).toEqual({
        sort: 'most_worn',
        filters: { self: { category: ['tops'] } },
      });
    });
  });

  describe('buildWardrobePrefsRedirectUrl', () => {
    it('returns null when no cookie is present', () => {
      expect(buildWardrobePrefsRedirectUrl({}, undefined, undefined)).toBeNull();
    });

    it('returns null when only default sort and no filters are saved', () => {
      const cookie = JSON.stringify({ sort: 'acquired_desc', filters: {} });
      expect(buildWardrobePrefsRedirectUrl({}, undefined, cookie)).toBeNull();
    });

    it('redirects to saved non-default sort and saved filters', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { self: { category: ['tops'], keyword: 'linen' } },
      });
      expect(buildWardrobePrefsRedirectUrl({}, undefined, cookie)).toBe(
        '/wardrobe?sort=most_worn&keyword=linen&category=tops',
      );
    });

    it('does not redirect when sort and filter keys are already in query', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { self: { category: ['tops'] } },
      });
      expect(
        buildWardrobePrefsRedirectUrl(
          { sort: 'name_asc', category: 'bottoms' },
          undefined,
          cookie,
        ),
      ).toBeNull();
    });

    it('respects explicit cleared filter submission (empty filter keys in query)', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { self: { category: ['tops'] } },
      });
      expect(
        buildWardrobePrefsRedirectUrl(
          { sort: 'most_worn', keyword: '', archived: '' },
          undefined,
          cookie,
        ),
      ).toBeNull();
    });

    it('scopes saved filters by ownerId', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: {
          self: { category: ['tops'] },
          '42': { color: ['black'] },
        },
      });
      expect(buildWardrobePrefsRedirectUrl({}, '42', cookie)).toBe(
        '/wardrobe?ownerId=42&sort=most_worn&color=black',
      );
    });

    it('preserves explicit query filters while adding missing saved sort', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { self: { category: ['tops'] } },
      });
      expect(
        buildWardrobePrefsRedirectUrl({ color: 'blue' }, undefined, cookie),
      ).toBe('/wardrobe?sort=most_worn&color=blue');
    });

    it('ignores invalid sort values in cookie', () => {
      const cookie = JSON.stringify({ sort: 'bogus_sort' });
      expect(buildWardrobePrefsRedirectUrl({}, undefined, cookie)).toBeNull();
    });
  });
});
