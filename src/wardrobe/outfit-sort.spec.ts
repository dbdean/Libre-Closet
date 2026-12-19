import { Outfit } from '../dal/entity/outfit.entity';
import { OutfitService } from './outfit.service';

describe('OutfitService sorting', () => {
  let service: OutfitService;
  let outfitRepository: { find: jest.Mock };
  let calendarRepository: { find: jest.Mock };

  beforeEach(() => {
    outfitRepository = {
      find: jest.fn(),
    };
    calendarRepository = {
      find: jest.fn(),
    };
    service = new OutfitService(
      outfitRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      calendarRepository as any,
    );
  });

  it('uses id DESC by default and for newest', async () => {
    outfitRepository.find.mockResolvedValue([]);
    await service.findAll(1);
    expect(outfitRepository.find).toHaveBeenCalledWith(
      { owner: { id: 1 } },
      { populate: ['garments', 'garments.photo'], orderBy: { id: 'DESC' } },
    );
  });

  it('passes orderBy for oldest, name_asc, and name_desc', async () => {
    outfitRepository.find.mockResolvedValue([]);

    await service.findAll(1, 'oldest');
    expect(outfitRepository.find).toHaveBeenLastCalledWith(
      { owner: { id: 1 } },
      { populate: ['garments', 'garments.photo'], orderBy: { id: 'ASC' } },
    );

    await service.findAll(1, 'name_asc');
    expect(outfitRepository.find).toHaveBeenLastCalledWith(
      { owner: { id: 1 } },
      {
        populate: ['garments', 'garments.photo'],
        orderBy: { name: 'ASC', id: 'DESC' },
      },
    );

    await service.findAll(1, 'name_desc');
    expect(outfitRepository.find).toHaveBeenLastCalledWith(
      { owner: { id: 1 } },
      {
        populate: ['garments', 'garments.photo'],
        orderBy: { name: 'DESC', id: 'DESC' },
      },
    );
  });

  it('sorts by most_worn and least_worn with wear count labels', async () => {
    const o1 = { id: 1, name: 'A' } as Outfit;
    const o2 = { id: 2, name: 'B' } as Outfit;
    const o3 = { id: 3, name: 'C' } as Outfit;
    outfitRepository.find.mockImplementation(() => Promise.resolve([o1, o2, o3]));
    calendarRepository.find.mockResolvedValue([
      { outfit: { id: 2 }, wornAt: new Date('2026-12-01T00:00:00Z') },
      { outfit: { id: 2 }, wornAt: new Date('2026-12-05T00:00:00Z') },
      { outfit: { id: 1 }, wornAt: new Date('2026-12-03T00:00:00Z') },
    ]);

    const mostWorn = await service.findAll(1, 'most_worn');
    expect(mostWorn.map((o) => [o.id, o.sortLabel])).toEqual([
      [2, '2 wears'],
      [1, '1 wear'],
      [3, 'Never worn'],
    ]);

    const leastWorn = await service.findAll(1, 'least_worn');
    expect(leastWorn.map((o) => [o.id, o.sortLabel])).toEqual([
      [3, 'Never worn'],
      [1, '1 wear'],
      [2, '2 wears'],
    ]);
  });

  it('sorts by last_worn_desc and last_worn_asc with formatted date labels', async () => {
    const o1 = { id: 1, name: 'A' } as Outfit;
    const o2 = { id: 2, name: 'B' } as Outfit;
    const o3 = { id: 3, name: 'C' } as Outfit;
    outfitRepository.find.mockImplementation(() => Promise.resolve([o1, o2, o3]));
    calendarRepository.find.mockResolvedValue([
      { outfit: { id: 1 }, wornAt: new Date('2026-12-10T12:00:00Z') },
      { outfit: { id: 2 }, wornAt: new Date('2026-12-02T12:00:00Z') },
      { outfit: { id: 2 }, wornAt: new Date('2026-12-05T12:00:00Z') },
    ]);

    const recent = await service.findAll(1, 'last_worn_desc');
    expect(recent.map((o) => o.id)).toEqual([1, 2, 3]);
    expect(recent[0].sortLabel).toMatch(/^Worn /);
    expect(recent[1].sortLabel).toMatch(/^Worn /);
    expect(recent[2].sortLabel).toBe('Never worn');

    const oldestWorn = await service.findAll(1, 'last_worn_asc');
    expect(oldestWorn.map((o) => o.id)).toEqual([3, 2, 1]);
    expect(oldestWorn[0].sortLabel).toBe('Never worn');
  });
});
