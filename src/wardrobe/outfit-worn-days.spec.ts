jest.mock('../weather/weather.service', () => ({
  WeatherService: class {},
}));

import { CalendarService } from './calendar.service';

describe('CalendarService outfit worn days', () => {
  let service: CalendarService;
  let calendarRepository: {
    find: jest.Mock;
    create: jest.Mock;
    getEntityManager: jest.Mock;
  };
  let outfitRepository: { findOne: jest.Mock };
  let userRepository: { findOneOrFail: jest.Mock };
  let persistAndFlush: jest.Mock;

  beforeEach(() => {
    persistAndFlush = jest.fn().mockResolvedValue(undefined);
    calendarRepository = {
      find: jest.fn(),
      create: jest.fn((data) => ({ ...data })),
      getEntityManager: jest.fn(() => ({ persistAndFlush })),
    };
    outfitRepository = {
      findOne: jest.fn(),
    };
    userRepository = {
      findOneOrFail: jest.fn(),
    };
    service = new CalendarService(
      calendarRepository as any,
      outfitRepository as any,
      userRepository as any,
      {} as any,
    );
  });

  it('sets wornAt when creating an entry with worn: true', async () => {
    const outfit = { id: 10, name: 'Test Outfit' };
    outfitRepository.findOne.mockResolvedValue(outfit);
    userRepository.findOneOrFail.mockResolvedValue({ id: 1 });
    const date = new Date('2026-12-19T00:00:00.000Z');

    const entry = await service.create(
      { date, outfitId: 10, worn: true },
      1,
    );

    expect(calendarRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        date,
        outfit,
        wornAt: date,
      }),
    );
    expect(entry.wornAt).toEqual(date);
    expect(persistAndFlush).toHaveBeenCalled();
  });

  it('leaves wornAt undefined when worn is false or omitted', async () => {
    const outfit = { id: 10, name: 'Test Outfit' };
    outfitRepository.findOne.mockResolvedValue(outfit);
    const date = new Date('2026-12-20T00:00:00.000Z');

    const entry = await service.create({ date, outfitId: 10 });

    expect(calendarRepository.create).toHaveBeenCalledWith({
      date,
      outfit,
      notes: undefined,
    });
    expect(entry.wornAt).toBeUndefined();
  });

  it('returns formatted calendar entries for an outfit ordered most recent first', async () => {
    calendarRepository.find.mockResolvedValue([
      {
        id: 2,
        date: new Date('2026-12-19T00:00:00.000Z'),
        wornAt: new Date('2026-12-19T00:00:00.000Z'),
      },
      {
        id: 1,
        date: new Date('2026-12-22T00:00:00.000Z'),
        wornAt: null,
      },
    ]);

    const entries = await service.getEntriesForOutfit(10, 1);

    expect(calendarRepository.find).toHaveBeenCalledWith(
      { owner: { id: 1 }, outfit: { id: 10 } },
      { orderBy: { date: 'DESC', id: 'DESC' } },
    );
    expect(entries).toEqual([
      {
        id: 2,
        dateParam: '2026-12-19',
        displayDate: '19 Dec 2026',
        isWorn: true,
      },
      {
        id: 1,
        dateParam: '2026-12-22',
        displayDate: '22 Dec 2026',
        isWorn: false,
      },
    ]);
  });

  it('groups worn dates by outfit ID', async () => {
    calendarRepository.find.mockResolvedValue([
      {
        id: 3,
        outfit: { id: 10 },
        date: new Date('2026-12-19T00:00:00.000Z'),
        wornAt: new Date('2026-12-19T00:00:00.000Z'),
      },
      {
        id: 2,
        outfit: { id: 10 },
        date: new Date('2026-12-12T00:00:00.000Z'),
        wornAt: new Date('2026-12-12T00:00:00.000Z'),
      },
      {
        id: 1,
        outfit: { id: 11 },
        date: new Date('2026-12-15T00:00:00.000Z'),
        wornAt: new Date('2026-12-15T00:00:00.000Z'),
      },
    ]);

    const map = await service.getWornDatesByOutfitIds([10, 11], 1);

    expect(map.get(10)).toEqual([
      { dateParam: '2026-12-19', formattedDate: '19 Dec 2026' },
      { dateParam: '2026-12-12', formattedDate: '12 Dec 2026' },
    ]);
    expect(map.get(11)).toEqual([
      { dateParam: '2026-12-15', formattedDate: '15 Dec 2026' },
    ]);
  });
});
