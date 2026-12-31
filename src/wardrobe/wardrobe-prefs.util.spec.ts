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
          JSON.stringify({ filters: { self: { category: 'tops' } } }),
        ),
      ).toEqual({
        filters: { self: { category: 'tops' } },
      });
    });
  });

  describe('buildWardrobePrefsRedirectUrl', () => {
    it('returns null when no cookie is present', () => {
      expect(buildWardrobePrefsRedirectUrl({}, undefined, undefined)).toBeNull();
    });

    it('redirects to saved filters when no filter keys are in query', () => {
      const cookie = JSON.stringify({
        filters: { self: { category: 'tops', keyword: 'linen' } },
      });
      expect(buildWardrobePrefsRedirectUrl({}, undefined, cookie)).toBe(
        '/wardrobe?keyword=linen&category=tops',
      );
    });

    it('does not redirect when filter keys are already in query', () => {
      const cookie = JSON.stringify({
        filters: { self: { category: 'tops' } },
      });
      expect(
        buildWardrobePrefsRedirectUrl({ category: 'bottoms' }, undefined, cookie),
      ).toBeNull();
    });

    it('respects explicit cleared filter submission (empty filter keys in query)', () => {
      const cookie = JSON.stringify({
        filters: { self: { category: 'tops' } },
      });
      expect(
        buildWardrobePrefsRedirectUrl({ keyword: '', archived: '' }, undefined, cookie),
      ).toBeNull();
    });

    it('scopes saved filters by ownerId', () => {
      const cookie = JSON.stringify({
        filters: {
          self: { category: 'tops' },
          '42': { color: 'black' },
        },
      });
      expect(buildWardrobePrefsRedirectUrl({}, '42', cookie)).toBe(
        '/wardrobe?ownerId=42&color=black',
      );
    });
  });
});
