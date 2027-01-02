import { BadRequestException, ConflictException } from '@nestjs/common';
import { OutfitService } from './outfit.service';
import { OutfitArchiveReason } from './outfit-archive-reason.enum';
import { OutfitRemovalReason } from './outfit-removal-reason.enum';
import { OutfitStatusAction } from '../dal/entity/outfit-status-history.entity';

describe('OutfitService lifecycle (archive, remove, delete)', () => {
  let service: OutfitService;
  let outfitRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    getEntityManager: jest.Mock;
  };
  let calendarRepo: {
    count: jest.Mock;
  };
  let historyRepo: {
    create: jest.Mock;
  };
  let em: {
    flush: jest.Mock;
    persist: jest.Mock;
    removeAndFlush: jest.Mock;
  };
  let fileService: {
    delete: jest.Mock;
    nobgFileName: jest.Mock;
    nobgFullFileName: jest.Mock;
  };

  beforeEach(() => {
    em = {
      flush: jest.fn().mockResolvedValue(undefined),
      persist: jest.fn(),
      removeAndFlush: jest.fn().mockResolvedValue(undefined),
    };
    outfitRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      getEntityManager: jest.fn().mockReturnValue(em),
    };
    calendarRepo = {
      count: jest.fn().mockResolvedValue(0),
    };
    historyRepo = {
      create: jest.fn((data) => data),
    };
    fileService = {
      delete: jest.fn().mockResolvedValue(undefined),
      nobgFileName: jest.fn((f: string) => `nobg/${f}`),
      nobgFullFileName: jest.fn((f: string) => `nobg-full/${f}`),
    };

    service = new OutfitService(
      outfitRepo as any,
      {} as any,
      {} as any,
      {} as any,
      fileService as any,
      calendarRepo as any,
      historyRepo as any,
    );
  });

  it('archives and unarchives an outfit while recording status history', async () => {
    const outfit: any = {
      id: 1,
      archived: false,
      removed: false,
      owner: { id: 10 },
    };
    outfitRepo.findOne.mockResolvedValue(outfit);

    const archivedAt = new Date('2027-01-02T00:00:00.000Z');
    await service.archive(
      1,
      10,
      OutfitArchiveReason.SEASONAL,
      archivedAt,
      'Summer only',
    );

    expect(outfit.archived).toBe(true);
    expect(outfit.archiveReason).toBe(OutfitArchiveReason.SEASONAL);
    expect(outfit.archivedAt).toEqual(archivedAt);
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: OutfitStatusAction.ARCHIVED,
        reason: OutfitArchiveReason.SEASONAL,
        note: 'Summer only',
      }),
    );

    await service.archive(1, 10);
    expect(outfit.archived).toBe(false);
    expect(outfit.archiveReason).toBeUndefined();
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: OutfitStatusAction.UNARCHIVED,
      }),
    );
  });

  it('blocks archiving a removed outfit', async () => {
    outfitRepo.findOne.mockResolvedValue({
      id: 2,
      archived: false,
      removed: true,
      owner: { id: 10 },
    });

    await expect(
      service.archive(2, 10, OutfitArchiveReason.SEASONAL),
    ).rejects.toThrow(BadRequestException);
  });

  it('removes and restores an outfit with history', async () => {
    const outfit: any = {
      id: 3,
      archived: true,
      archiveReason: OutfitArchiveReason.SEASONAL,
      removed: false,
      owner: { id: 10 },
    };
    outfitRepo.findOne.mockResolvedValue(outfit);

    await service.removeFromOutfits(
      3,
      10,
      OutfitRemovalReason.RETIRED,
      new Date('2027-01-02T00:00:00.000Z'),
      'No longer fits',
    );

    expect(outfit.removed).toBe(true);
    expect(outfit.removalReason).toBe(OutfitRemovalReason.RETIRED);
    expect(outfit.archived).toBe(false);
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: OutfitStatusAction.REMOVED,
        reason: OutfitRemovalReason.RETIRED,
      }),
    );

    await service.removeFromOutfits(3, 10);
    expect(outfit.removed).toBe(false);
    expect(outfit.removalReason).toBeUndefined();
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: OutfitStatusAction.RESTORED,
      }),
    );
  });

  it('blocks hard delete when outfit has been worn, and deletes when unworn', async () => {
    outfitRepo.findOne.mockResolvedValueOnce({
      id: 4,
      owner: { id: 10 },
    });
    calendarRepo.count.mockResolvedValueOnce(2);

    await expect(service.remove(4, 10)).rejects.toThrow(ConflictException);
    expect(em.removeAndFlush).not.toHaveBeenCalled();

    const unwornOutfit = {
      id: 5,
      owner: { id: 10 },
      selfie: { fileName: 'selfie.webp' },
    };
    outfitRepo.findOne.mockResolvedValueOnce(unwornOutfit);
    calendarRepo.count.mockResolvedValueOnce(0);

    await service.remove(5, 10);
    expect(fileService.delete).toHaveBeenCalledWith('selfie.webp');
    expect(em.removeAndFlush).toHaveBeenCalledWith(unwornOutfit);
  });

  it('filters archived and removed outfits live in findAll (including garment status)', async () => {
    const active = { id: 1, archived: false, removed: false, garments: { getItems: () => [{ archived: false, removed: false }] } };
    const archivedByGarment = { id: 2, archived: false, removed: false, garments: { getItems: () => [{ archived: true, removed: false }] } };
    const removedByGarment = { id: 3, archived: false, removed: false, garments: { getItems: () => [{ archived: false, removed: true }] } };
    outfitRepo.find.mockResolvedValue([active, archivedByGarment, removedByGarment]);

    expect((await service.findAll(10, 'newest', {})).map((o) => o.id)).toEqual([1]);
    expect((await service.findAll(10, 'newest', { archived: 'all' })).map((o) => o.id)).toEqual([1, 2]);
    expect((await service.findAll(10, 'newest', { archived: 'true' })).map((o) => o.id)).toEqual([2]);
    expect((await service.findAll(10, 'newest', { removed: 'true' })).map((o) => o.id)).toEqual([3]);
  });

  it('ignores stale garment_removed and garment_archived flags on outfits whose garments are now active', () => {
    const staleRemoved = {
      id: 10,
      archived: false,
      removed: true,
      removalReason: OutfitRemovalReason.GARMENT_REMOVED,
      garments: { getItems: () => [{ archived: false, removed: false }] },
    } as any;
    const staleArchived = {
      id: 11,
      archived: true,
      archiveReason: OutfitArchiveReason.GARMENT_ARCHIVED,
      removed: false,
      garments: { getItems: () => [{ archived: false, removed: false }] },
    } as any;
    const explicitlyRemoved = {
      id: 12,
      archived: false,
      removed: true,
      removalReason: OutfitRemovalReason.RETIRED,
      garments: { getItems: () => [{ archived: false, removed: false }] },
    } as any;

    expect(service.getEffectiveStatus(staleRemoved)).toEqual({
      archived: false,
      archiveReason: undefined,
      removed: false,
      removalReason: undefined,
    });
    expect(service.getEffectiveStatus(staleArchived)).toEqual({
      archived: false,
      archiveReason: undefined,
      removed: false,
      removalReason: undefined,
    });
    expect(service.getEffectiveStatus(explicitlyRemoved)).toEqual({
      archived: false,
      archiveReason: undefined,
      removed: true,
      removalReason: OutfitRemovalReason.RETIRED,
    });
  });
});
