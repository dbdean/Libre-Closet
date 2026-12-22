import { OutfitService } from './outfit.service';

jest.mock('@mikro-orm/core', () => {
  const actual = jest.requireActual('@mikro-orm/core');
  return {
    ...actual,
    wrap: jest.fn((entity) => ({
      assign: jest.fn((data) => Object.assign(entity, data)),
    })),
  };
});

describe('OutfitService (tags)', () => {
  let service: OutfitService;
  let outfitRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    getEntityManager: jest.Mock;
  };
  let garmentRepo: { find: jest.Mock };
  let userRepo: { findOneOrFail: jest.Mock };
  let garmentService: { resolveOrCreateTags: jest.Mock };
  let em: { persistAndFlush: jest.Mock; flush: jest.Mock };

  beforeEach(() => {
    em = {
      persistAndFlush: jest.fn().mockResolvedValue(undefined),
      flush: jest.fn().mockResolvedValue(undefined),
    };
    outfitRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      create: jest.fn((data) => ({
        ...data,
        garments: { set: jest.fn() },
        tags: { set: jest.fn() },
      })),
      getEntityManager: jest.fn().mockReturnValue(em),
    };
    garmentRepo = { find: jest.fn().mockResolvedValue([]) };
    userRepo = { findOneOrFail: jest.fn().mockResolvedValue({ id: 1 }) };
    garmentService = {
      resolveOrCreateTags: jest.fn().mockResolvedValue([]),
    };

    service = new OutfitService(
      outfitRepo as any,
      garmentRepo as any,
      userRepo as any,
      garmentService as any,
    );
  });

  describe('findAll', () => {
    it('builds OR within the same namespace and AND across namespaces', async () => {
      await service.findAll(1, undefined, {
        tag: ['occasion:work', 'season:spring', 'season:summer'],
      });

      expect(outfitRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: { id: 1 },
          $and: [
            { tags: { namespace: 'occasion', value: 'work' } },
            {
              $or: [
                { tags: { namespace: 'season', value: 'spring' } },
                { tags: { namespace: 'season', value: 'summer' } },
              ],
            },
          ],
        }),
        { populate: ['garments', 'garments.photo', 'selfie', 'tags'], orderBy: { id: 'DESC' } },
      );
    });
  });

  describe('create and update', () => {
    it('resolves and sets tags on create when provided', async () => {
      const resolved = [{ id: 10, namespace: 'occasion', value: 'work' }];
      garmentService.resolveOrCreateTags.mockResolvedValue(resolved);

      const outfit = await service.create(
        { name: 'Office', tags: ['occasion:work'] },
        1,
      );

      expect(garmentService.resolveOrCreateTags).toHaveBeenCalledWith(
        ['occasion:work'],
        1,
      );
      expect(outfit.tags.set).toHaveBeenCalledWith(resolved);
      expect(em.persistAndFlush).toHaveBeenCalledWith(outfit);
    });

    it('resolves and updates tags on update including clearing with empty array', async () => {
      const existingOutfit = {
        id: 5,
        name: 'Weekend',
        notes: 'Casual',
        slots: [],
        owner: { id: 1 },
        garments: { set: jest.fn() },
        tags: { set: jest.fn() },
      };
      outfitRepo.findOne.mockResolvedValue(existingOutfit);

      await service.update(5, { tags: [] }, 1);

      expect(garmentService.resolveOrCreateTags).toHaveBeenCalledWith([], 1);
      expect(existingOutfit.tags.set).toHaveBeenCalledWith([]);
      expect(em.flush).toHaveBeenCalled();
    });
  });

  describe('findAvailableTagGroups', () => {
    it('groups outfit tags by namespace with ungrouped tags last', async () => {
      outfitRepo.find.mockResolvedValue([
        {
          tags: {
            getItems: () => [
              { namespace: 'season', value: 'summer' },
              { namespace: null, value: 'favorite' },
              { namespace: 'occasion', value: 'date' },
            ],
          },
        },
        {
          tags: {
            getItems: () => [
              { namespace: 'season', value: 'spring' },
              { namespace: undefined, value: 'casual' },
            ],
          },
        },
      ]);

      const groups = await service.findAvailableTagGroups(1);

      expect(groups).toEqual([
        { namespace: 'occasion', values: ['date'] },
        { namespace: 'season', values: ['spring', 'summer'] },
        { namespace: null, values: ['casual', 'favorite'] },
      ]);
    });
  });
});
