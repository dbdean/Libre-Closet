import { OutfitService } from './outfit.service';

describe('OutfitService (search)', () => {
  let service: OutfitService;
  let outfitRepo: { find: jest.Mock };

  beforeEach(() => {
    outfitRepo = { find: jest.fn().mockResolvedValue([]) };
    service = new OutfitService(
      outfitRepo as any,
      {} as any,
      {} as any,
      {} as any,
    );
  });

  it('queries without $or when keyword is omitted or blank', async () => {
    await service.findAll(1, '   ');

    expect(outfitRepo.find).toHaveBeenCalledWith(
      { owner: { id: 1 } },
      { populate: ['garments', 'garments.photo'] },
    );
  });

  it('filters by name, notes, and garment name when keyword is provided', async () => {
    await service.findAll(1, ' linen ');

    expect(outfitRepo.find).toHaveBeenCalledWith(
      {
        owner: { id: 1 },
        $or: [
          { name: { $like: '%linen%' } },
          { notes: { $like: '%linen%' } },
          { garments: { name: { $like: '%linen%' } } },
        ],
      },
      { populate: ['garments', 'garments.photo'] },
    );
  });
});
