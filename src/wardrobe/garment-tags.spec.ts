import { GarmentService } from './garment.service';

describe('GarmentService (tags)', () => {
  let service: GarmentService;
  let garmentRepo: { find: jest.Mock };
  let tagRepo: { find: jest.Mock; create: jest.Mock };
  let userRepo: { findOneOrFail: jest.Mock };
  let fileService: Record<string, jest.Mock>;
  let shareService: Record<string, jest.Mock>;

  beforeEach(() => {
    garmentRepo = { find: jest.fn().mockResolvedValue([]) };
    tagRepo = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((data) => data),
    };
    userRepo = { findOneOrFail: jest.fn() };
    fileService = {};
    shareService = {};

    service = new GarmentService(
      garmentRepo as any,
      tagRepo as any,
      userRepo as any,
      fileService as any,
      shareService as any,
    );
  });

  describe('parseTagStrings', () => {
    it('parses namespaced and ungrouped tags with trimming and deduplication', () => {
      const parsed = service.parseTagStrings([
        ' gender_presentation : femme ',
        'skirt_length:midi',
        'GENDER_PRESENTATION:Femme',
        'summer',
        '',
        'skirt_length:',
      ]);

      expect(parsed).toEqual([
        { namespace: 'gender_presentation', value: 'femme' },
        { namespace: 'skirt_length', value: 'midi' },
        { namespace: undefined, value: 'summer' },
      ]);
    });

    it('parses JSON array strings', () => {
      const parsed = service.parseTagStrings(
        '["gender_presentation:masc","casual"]',
      );
      expect(parsed).toEqual([
        { namespace: 'gender_presentation', value: 'masc' },
        { namespace: undefined, value: 'casual' },
      ]);
    });
  });

  describe('findAll', () => {
    it('builds OR within the same namespace and AND across namespaces', async () => {
      await service.findAll(1, {
        tag: [
          'gender_presentation:femme',
          'skirt_length:mini',
          'skirt_length:midi',
        ],
      });

      expect(garmentRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: { id: 1 },
          archived: false,
          $and: [
            {
              tags: { namespace: 'gender_presentation', value: 'femme' },
            },
            {
              $or: [
                { tags: { namespace: 'skirt_length', value: 'mini' } },
                { tags: { namespace: 'skirt_length', value: 'midi' } },
              ],
            },
          ],
        }),
        expect.objectContaining({ populate: ['photo', 'tags'] }),
      );
    });

    it('supports excluded tags prefixed with ! via $none', async () => {
      await service.findAll(1, {
        tag: ['gender_presentation:femme', '!season:winter'],
      });

      expect(garmentRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: { id: 1 },
          archived: false,
          $and: [
            { tags: { namespace: 'gender_presentation', value: 'femme' } },
            {
              tags: {
                $none: { namespace: 'season', value: 'winter' },
              },
            },
          ],
        }),
        expect.objectContaining({ populate: ['photo', 'tags'] }),
      );
    });

    it('supports __none__ and !__none__ for unset vs any-tag-set in a namespace', async () => {
      await service.findAll(1, {
        tag: ['season:__none__', '!material:__none__'],
      });

      expect(garmentRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: { id: 1 },
          archived: false,
          $and: [
            { tags: { $none: { namespace: 'season' } } },
            { tags: { namespace: 'material' } },
          ],
        }),
        { populate: ['photo', 'tags'], orderBy: { id: 'DESC' } },
      );
    });
  });

  describe('findAvailableFilters', () => {
    it('groups tags by namespace with ungrouped tags last', async () => {
      garmentRepo.find.mockResolvedValue([
        {
          category: 'skirt',
          tags: {
            getItems: () => [
              { namespace: 'skirt_length', value: 'midi' },
              { namespace: null, value: 'summer' },
              { namespace: 'gender_presentation', value: 'femme' },
            ],
          },
        },
        {
          category: 'skirt',
          tags: {
            getItems: () => [
              { namespace: 'skirt_length', value: 'mini' },
              { namespace: undefined, value: 'casual' },
            ],
          },
        },
      ]);

      const filters = await service.findAvailableFilters(1);

      expect(filters.tagGroups).toEqual([
        { namespace: 'gender_presentation', values: ['femme'] },
        { namespace: 'skirt_length', values: ['midi', 'mini'] },
        { namespace: null, values: ['casual', 'summer'] },
      ]);
    });

    it('sorts tag values by descending usage count with alphabetical tie-breaker', async () => {
      garmentRepo.find.mockResolvedValue([
        {
          category: 'top',
          tags: {
            getItems: () => [
              { namespace: 'season', value: 'winter' },
              { namespace: 'season', value: 'summer' },
              { namespace: 'season', value: 'autumn' },
            ],
          },
        },
        {
          category: 'top',
          tags: {
            getItems: () => [
              { namespace: 'season', value: 'summer' },
              { namespace: 'season', value: 'autumn' },
            ],
          },
        },
        {
          category: 'top',
          tags: {
            getItems: () => [{ namespace: 'season', value: 'summer' }],
          },
        },
      ]);

      const filters = await service.findAvailableFilters(1);

      expect(filters.tagGroups).toEqual([
        { namespace: 'season', values: ['summer', 'autumn', 'winter'] },
      ]);
    });
  });
});
