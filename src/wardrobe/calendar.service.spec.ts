import { CalendarService } from './calendar.service';

describe('CalendarService.getWornSummaryByOutfitIds', () => {
  const makeService = (entries: Array<{ outfit: { id: number }; wornAt: Date | null }>) => {
    const calendarRepository = {
      find: jest.fn().mockResolvedValue(entries),
    };
    const service = new CalendarService(
      calendarRepository as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, calendarRepository };
  };

  it('returns an empty map without querying when outfitIds is empty', async () => {
    const { service, calendarRepository } = makeService([]);

    const result = await service.getWornSummaryByOutfitIds([], 42);

    expect(result.size).toBe(0);
    expect(calendarRepository.find).not.toHaveBeenCalled();
  });

  it('aggregates wear counts and keeps the latest wornAt per outfit', async () => {
    const d1 = new Date('2026-01-10T10:00:00Z');
    const d2 = new Date('2026-03-15T10:00:00Z');
    const d3 = new Date('2026-02-01T10:00:00Z');
    const { service, calendarRepository } = makeService([
      { outfit: { id: 10 }, wornAt: d1 },
      { outfit: { id: 10 }, wornAt: d2 },
      { outfit: { id: 10 }, wornAt: d3 },
      { outfit: { id: 20 }, wornAt: d3 },
      { outfit: { id: 30 }, wornAt: null },
    ]);

    const result = await service.getWornSummaryByOutfitIds([10, 20, 30], 7);

    expect(calendarRepository.find).toHaveBeenCalledWith(
      {
        owner: { id: 7 },
        outfit: { id: { $in: [10, 20, 30] } },
        wornAt: { $ne: null },
      },
      { orderBy: { wornAt: 'DESC' } },
    );
    expect(result.get(10)).toEqual({ count: 3, latestWornAt: d2 });
    expect(result.get(20)).toEqual({ count: 1, latestWornAt: d3 });
    expect(result.has(30)).toBe(false);
  });

  it('queries with owner: null when userId is omitted', async () => {
    const { service, calendarRepository } = makeService([]);

    await service.getWornSummaryByOutfitIds([5]);

    expect(calendarRepository.find).toHaveBeenCalledWith(
      {
        owner: null,
        outfit: { id: { $in: [5] } },
        wornAt: { $ne: null },
      },
      { orderBy: { wornAt: 'DESC' } },
    );
  });
});
