import {
  buildOutfitsPrefsRedirectUrl,
  parseOutfitsPrefsCookie,
} from './outfits-prefs.util';

describe('outfits-prefs.util', () => {
  describe('parseOutfitsPrefsCookie', () => {
    it('returns empty object for missing or invalid JSON', () => {
      expect(parseOutfitsPrefsCookie(undefined)).toEqual({});
      expect(parseOutfitsPrefsCookie('')).toEqual({});
      expect(parseOutfitsPrefsCookie('not-json')).toEqual({});
      expect(parseOutfitsPrefsCookie('[]')).toEqual({});
    });

    it('parses valid JSON object', () => {
      expect(
        parseOutfitsPrefsCookie(
          JSON.stringify({
            sort: 'most_worn',
            filters: { tag: ['season:summer'], keyword: 'linen' },
          }),
        ),
      ).toEqual({
        sort: 'most_worn',
        filters: { tag: ['season:summer'], keyword: 'linen' },
      });
    });
  });

  describe('buildOutfitsPrefsRedirectUrl', () => {
    it('returns null when no cookie is present', () => {
      expect(buildOutfitsPrefsRedirectUrl({}, undefined)).toBeNull();
    });

    it('returns null when only default sort and no filters are saved', () => {
      const cookie = JSON.stringify({ sort: 'newest', filters: {} });
      expect(buildOutfitsPrefsRedirectUrl({}, cookie)).toBeNull();
    });

    it('redirects to saved non-default sort and saved filters', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: {
          keyword: 'linen',
          archived: 'all',
          tag: ['season:summer', '!occasion:formal'],
        },
      });
      expect(buildOutfitsPrefsRedirectUrl({}, cookie)).toBe(
        '/outfits?sort=most_worn&keyword=linen&archived=all&tag=season%3Asummer&tag=%21occasion%3Aformal',
      );
    });

    it('does not redirect when sort and filter keys are already in query', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { tag: ['season:summer'] },
      });
      expect(
        buildOutfitsPrefsRedirectUrl(
          { sort: 'name_asc', tag: 'occasion:casual' },
          cookie,
        ),
      ).toBeNull();
    });

    it('preserves explicit query sort while restoring saved filters', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { keyword: 'linen', removed: 'true' },
      });
      expect(
        buildOutfitsPrefsRedirectUrl({ sort: 'name_asc' }, cookie),
      ).toBe('/outfits?sort=name_asc&keyword=linen&removed=true');
    });

    it('preserves explicit query filters while restoring saved sort', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { keyword: 'old' },
      });
      expect(
        buildOutfitsPrefsRedirectUrl({ keyword: 'new' }, cookie),
      ).toBe('/outfits?sort=most_worn&keyword=new');
    });

    it('respects explicit cleared filter submission (empty filter keys in query)', () => {
      const cookie = JSON.stringify({
        sort: 'most_worn',
        filters: { tag: ['season:summer'] },
      });
      expect(
        buildOutfitsPrefsRedirectUrl(
          { sort: 'most_worn', keyword: '', archived: '' },
          cookie,
        ),
      ).toBeNull();
    });

    it('ignores invalid sort values in cookie', () => {
      const cookie = JSON.stringify({
        sort: 'invalid_sort',
        filters: {},
      });
      expect(buildOutfitsPrefsRedirectUrl({}, cookie)).toBeNull();
    });
  });
});
