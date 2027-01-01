import { BadRequestException } from '@nestjs/common';
import { GarmentService } from './garment.service';

function makeService(overrides?: {
  garments?: any[];
  calendarEntries?: any[];
}) {
  const garments = overrides?.garments ?? [];
  const calendarEntries = overrides?.calendarEntries ?? [];

  const em = {
    persistAndFlush: jest.fn().mockResolvedValue(undefined),
    flush: jest.fn().mockResolvedValue(undefined),
  };

  const garmentRepository = {
    find: jest.fn().mockImplementation(async () => [...garments]),
    findOne: jest.fn().mockImplementation(async (id: number) =>
      garments.find((g) => g.id === id),
    ),
    create: jest.fn().mockImplementation((data: any) => ({ ...data })),
    getEntityManager: jest.fn().mockReturnValue(em),
  };

  const calendarRepository = {
    find: jest.fn().mockResolvedValue(calendarEntries),
    count: jest.fn().mockResolvedValue(0),
  };

  const tagRepository = {
    find: jest.fn().mockResolvedValue([]),
  };

  const userRepository = {
    findOneOrFail: jest.fn().mockResolvedValue({ id: 1 }),
  };

  const fileService = {};
  const shareService = {
    canView: jest.fn().mockResolvedValue(true),
    canManage: jest.fn().mockResolvedValue(true),
  };

  const service = new GarmentService(
    garmentRepository as any,
    calendarRepository as any,
    tagRepository as any,
    userRepository as any,
    fileService as any,
    shareService as any,
  );

  return { service, garmentRepository, calendarRepository, em };
}

function makeCalendarEntry(garmentIds: number[], wornAt: Date) {
  const outfit = {
    garments: {
      getItems: () => garmentIds.map((id) => ({ id })),
    },
  };
  return {
    wornAt,
    outfit: { getEntity: () => outfit },
  };
}

describe('GarmentService cost & cost-per-wear', () => {
  it('parseCost handles undefined, empty string, zero, decimals, and invalid input', () => {
    const { service } = makeService();
    expect(service.parseCost(undefined)).toBeUndefined();
    expect(service.parseCost(null)).toBeUndefined();
    expect(service.parseCost('')).toBeUndefined();
    expect(service.parseCost('   ')).toBeUndefined();
    expect(service.parseCost('0')).toBe(0);
    expect(service.parseCost(0)).toBe(0);
    expect(service.parseCost('49.956')).toBe(49.96);
    expect(service.parseCost(120)).toBe(120);
    expect(() => service.parseCost('-5')).toThrow(BadRequestException);
    expect(() => service.parseCost('abc')).toThrow(BadRequestException);
  });

  it('create and update persist parsed cost and allow clearing cost', async () => {
    const existing: any = { id: 10, name: 'Coat', category: 'outerwear', cost: 100 };
    const { service } = makeService({ garments: [existing] });

    const created = await service.create({
      name: 'Tee',
      category: 'tops',
      cost: '29.95',
    });
    expect(created.cost).toBe(29.95);

    const updated = await service.update(10, { cost: '85.5' });
    expect(updated.cost).toBe(85.5);

    const cleared = await service.update(10, { cost: '' });
    expect(cleared.cost).toBeUndefined();
  });

  it('sorts by cost_desc and cost_asc with missing cost last', async () => {
    const garments = [
      { id: 1, name: 'NoCost', cost: undefined },
      { id: 2, name: 'Cheap', cost: 15 },
      { id: 3, name: 'Pricey', cost: 120 },
      { id: 4, name: 'Free', cost: 0 },
    ];
    const { service } = makeService({ garments });

    const desc = await service.findAll(undefined, { sort: 'cost_desc' });
    expect(desc.map((g) => g.id)).toEqual([3, 2, 4, 1]);
    expect(desc.map((g: any) => g.sortLabel)).toEqual([
      '$120.00',
      '$15.00',
      '$0.00',
      'No cost',
    ]);

    const asc = await service.findAll(undefined, { sort: 'cost_asc' });
    expect(asc.map((g) => g.id)).toEqual([4, 2, 3, 1]);
  });

  it('sorts by cpw_desc and cpw_asc with unworn-with-cost highest and missing-cost last', async () => {
    const garments = [
      { id: 1, name: 'NoCost', cost: undefined },
      { id: 2, name: 'UnwornCheap', cost: 20 },
      { id: 3, name: 'UnwornPricey', cost: 100 },
      { id: 4, name: 'WornOnce', cost: 60 }, // $60/wear
      { id: 5, name: 'WornFourTimes', cost: 80 }, // $20/wear
    ];
    const calendarEntries = [
      makeCalendarEntry([4], new Date('2026-12-01')),
      makeCalendarEntry([5], new Date('2026-12-02')),
      makeCalendarEntry([5], new Date('2026-12-03')),
      makeCalendarEntry([5], new Date('2026-12-04')),
      makeCalendarEntry([5], new Date('2026-12-05')),
    ];
    const { service } = makeService({ garments, calendarEntries });

    const desc = await service.findAll(undefined, { sort: 'cpw_desc' });
    expect(desc.map((g) => g.id)).toEqual([3, 2, 4, 5, 1]);
    expect(desc.map((g: any) => g.sortLabel)).toEqual([
      '$100.00 · Never worn',
      '$20.00 · Never worn',
      '$60.00/wear',
      '$20.00/wear',
      'No cost',
    ]);

    const asc = await service.findAll(undefined, { sort: 'cpw_asc' });
    expect(asc.map((g) => g.id)).toEqual([5, 4, 2, 3, 1]);
  });
});
