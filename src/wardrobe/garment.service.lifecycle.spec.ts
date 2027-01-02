import { BadRequestException, ConflictException } from '@nestjs/common';
import { GarmentService } from './garment.service';
import { ArchiveReason } from './archive-reason.enum';
import { RemovalReason } from './removal-reason.enum';
import { GarmentStatusAction } from '../dal/entity/garment-status-history.entity';

describe('GarmentService lifecycle (archive, remove, delete)', () => {
  let service: GarmentService;
  let garmentRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    getEntityManager: jest.Mock;
  };
  let historyRepo: {
    create: jest.Mock;
    getEntityManager: jest.Mock;
  };
  let em: {
    flush: jest.Mock;
    persist: jest.Mock;
    removeAndFlush: jest.Mock;
  };
  let fileService: {
    delete: jest.Mock;
    nobgFileName: jest.Mock;
  };

  beforeEach(() => {
    em = {
      flush: jest.fn().mockResolvedValue(undefined),
      persist: jest.fn(),
      removeAndFlush: jest.fn().mockResolvedValue(undefined),
    };
    garmentRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      getEntityManager: jest.fn().mockReturnValue(em),
    };
    historyRepo = {
      create: jest.fn((data) => data),
      getEntityManager: jest.fn().mockReturnValue(em),
    };
    fileService = {
      delete: jest.fn().mockResolvedValue(undefined),
      nobgFileName: jest.fn((f: string) => `nobg/${f}`),
      nobgFullFileName: jest.fn((f: string) => `nobg-full/${f}`),
    } as any;

    service = new GarmentService(
      garmentRepo as any,
      {} as any,
      {} as any,
      historyRepo as any,
      {} as any,
      fileService as any,
      {} as any,
    );
  });

  it('archives and unarchives a garment while recording status history', async () => {
    const garment: any = {
      id: 1,
      archived: false,
      removed: false,
      owner: { id: 10 },
      outfits: [],
    };
    garmentRepo.findOne.mockResolvedValue(garment);

    const archivedAt = new Date('2027-01-02T00:00:00.000Z');
    await service.archive(
      1,
      10,
      ArchiveReason.LENT_OUT,
      archivedAt,
      'Lent to Alex',
    );

    expect(garment.archived).toBe(true);
    expect(garment.archiveReason).toBe(ArchiveReason.LENT_OUT);
    expect(garment.archivedAt).toEqual(archivedAt);
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: GarmentStatusAction.ARCHIVED,
        reason: ArchiveReason.LENT_OUT,
        note: 'Lent to Alex',
        occurredAt: archivedAt,
      }),
    );

    const unarchivedAt = new Date('2027-02-01T00:00:00.000Z');
    await service.archive(1, 10, undefined, unarchivedAt);

    expect(garment.archived).toBe(false);
    expect(garment.archiveReason).toBeUndefined();
    expect(garment.archivedAt).toBeUndefined();
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: GarmentStatusAction.UNARCHIVED,
        occurredAt: unarchivedAt,
      }),
    );
  });

  it('blocks archiving a removed garment', async () => {
    garmentRepo.findOne.mockResolvedValue({
      id: 2,
      archived: false,
      removed: true,
      owner: { id: 10 },
      outfits: [],
    });

    await expect(
      service.archive(2, 10, ArchiveReason.IN_STORAGE),
    ).rejects.toThrow(BadRequestException);
  });

  it('removes an archived garment (clearing archive state) and restores it with history', async () => {
    const garment: any = {
      id: 3,
      archived: true,
      archiveReason: ArchiveReason.IN_STORAGE,
      archivedAt: new Date('2026-11-01'),
      removed: false,
      owner: { id: 10 },
      outfits: [{ id: 99 }],
    };
    garmentRepo.findOne.mockResolvedValue(garment);

    const removedAt = new Date('2027-01-02T00:00:00.000Z');
    await service.removeFromWardrobe(
      3,
      10,
      RemovalReason.DONATED,
      removedAt,
      'Op shop',
    );

    expect(garment.removed).toBe(true);
    expect(garment.removalReason).toBe(RemovalReason.DONATED);
    expect(garment.removedAt).toEqual(removedAt);
    expect(garment.archived).toBe(false);
    expect(garment.archiveReason).toBeUndefined();
    expect(garment.archivedAt).toBeUndefined();
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: GarmentStatusAction.REMOVED,
        reason: RemovalReason.DONATED,
        note: 'Op shop',
      }),
    );

    await service.removeFromWardrobe(3, 10);
    expect(garment.removed).toBe(false);
    expect(garment.removalReason).toBeUndefined();
    expect(garment.removedAt).toBeUndefined();
    expect(em.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        action: GarmentStatusAction.RESTORED,
      }),
    );
  });

  it('blocks hard delete when garment is in an outfit, and deletes with photo cleanup when unused', async () => {
    garmentRepo.findOne.mockResolvedValueOnce({
      id: 4,
      owner: { id: 10 },
      outfits: [{ id: 12 }],
    });

    await expect(service.remove(4, 10)).rejects.toThrow(ConflictException);
    expect(em.removeAndFlush).not.toHaveBeenCalled();

    const unusedGarment = {
      id: 5,
      owner: { id: 10 },
      outfits: [],
      photo: { fileName: 'abc.webp' },
    };
    garmentRepo.findOne.mockResolvedValueOnce(unusedGarment);

    await service.remove(5, 10);
    expect(fileService.delete).toHaveBeenCalledWith('abc.webp');
    expect(fileService.delete).toHaveBeenCalledWith('nobg/abc.webp');
    expect(em.removeAndFlush).toHaveBeenCalledWith(unusedGarment);
  });

  it('filters archived and removed garments appropriately in findAll', async () => {
    await service.findAll(10, {});
    expect(garmentRepo.find).toHaveBeenLastCalledWith(
      { owner: { id: 10 }, archived: false, removed: false },
      expect.any(Object),
    );

    await service.findAll(10, { archived: 'all' });
    expect(garmentRepo.find).toHaveBeenLastCalledWith(
      { owner: { id: 10 }, removed: false },
      expect.any(Object),
    );

    await service.findAll(10, { archived: 'true' });
    expect(garmentRepo.find).toHaveBeenLastCalledWith(
      { owner: { id: 10 }, archived: true, removed: false },
      expect.any(Object),
    );

    await service.findAll(10, { removed: 'all' });
    expect(garmentRepo.find).toHaveBeenLastCalledWith(
      { owner: { id: 10 }, archived: false },
      expect.any(Object),
    );

    await service.findAll(10, { removed: 'true' });
    expect(garmentRepo.find).toHaveBeenLastCalledWith(
      { owner: { id: 10 }, archived: false, removed: true },
      expect.any(Object),
    );

    await service.findAll(10, { removalReason: RemovalReason.REPURPOSED });
    expect(garmentRepo.find).toHaveBeenLastCalledWith(
      {
        owner: { id: 10 },
        removed: true,
        removalReason: RemovalReason.REPURPOSED,
      },
      expect.any(Object),
    );
  });
});
