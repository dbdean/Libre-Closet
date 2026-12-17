import { OutfitService } from './outfit.service';
import { File } from '../dal/entity/file.entity';
import { Outfit } from '../dal/entity/outfit.entity';
import { Readable } from 'stream';

describe('OutfitService selfie methods', () => {
  let service: OutfitService;
  let outfitRepository: Record<string, jest.Mock>;
  let fileService: Record<string, jest.Mock>;
  let em: { flush: jest.Mock; removeAndFlush: jest.Mock };

  beforeEach(() => {
    em = {
      flush: jest.fn().mockResolvedValue(undefined),
      removeAndFlush: jest.fn().mockResolvedValue(undefined),
    };
    outfitRepository = {
      findOne: jest.fn(),
      getEntityManager: jest.fn().mockReturnValue(em),
    };
    fileService = {
      storeImageFromFileUpload: jest.fn(),
      storeNobgVariantFromStream: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
      nobgFileName: jest.fn((name: string) =>
        name.replace(/(\.[^.]+)$/, '-nobg$1'),
      ),
      nobgFullFileName: jest.fn((name: string) =>
        name.replace(/(\.[^.]+)$/, '-nobg-full$1'),
      ),
    };
    service = new OutfitService(
      outfitRepository as any,
      {} as any,
      {} as any,
      {} as any,
      fileService as any,
    );
  });

  it('stores photo and nobgPhoto and deletes previous selfie files', async () => {
    const oldSelfie = { fileName: 'old-selfie.webp' } as File;
    const newSelfie = { id: 9, fileName: 'new-selfie.webp' } as File;
    const outfit = {
      id: 1,
      owner: { id: 7 },
      selfie: oldSelfie,
    } as unknown as Outfit;

    outfitRepository.findOne.mockResolvedValue(outfit);
    fileService.storeImageFromFileUpload.mockResolvedValue(newSelfie);

    async function* mockFiles() {
      yield {
        fieldname: 'photo',
        file: Readable.from([]),
      } as any;
      yield {
        fieldname: 'nobgPhoto',
        file: Readable.from([]),
      } as any;
    }

    const result = await service.updateSelfie(1, mockFiles(), 7);

    expect(fileService.storeImageFromFileUpload).toHaveBeenCalledTimes(1);
    expect(fileService.storeNobgVariantFromStream).toHaveBeenCalledTimes(1);
    expect(fileService.delete).toHaveBeenCalledWith('old-selfie.webp');
    expect(fileService.delete).toHaveBeenCalledWith('old-selfie-nobg.webp');
    expect(fileService.delete).toHaveBeenCalledWith('old-selfie-nobg-full.webp');
    expect(result.selfie).toBe(newSelfie);
    expect(em.flush).toHaveBeenCalledTimes(1);
  });

  it('removes selfie files and clears outfit.selfie', async () => {
    const outfit = {
      id: 1,
      owner: { id: 7 },
      selfie: { fileName: 'selfie.webp' },
    } as unknown as Outfit;
    outfitRepository.findOne.mockResolvedValue(outfit);

    await service.removeSelfie(1, 7);

    expect(fileService.delete).toHaveBeenCalledWith('selfie.webp');
    expect(fileService.delete).toHaveBeenCalledWith('selfie-nobg.webp');
    expect(fileService.delete).toHaveBeenCalledWith('selfie-nobg-full.webp');
    expect(outfit.selfie).toBeUndefined();
    expect(em.flush).toHaveBeenCalledTimes(1);
  });

  it('deletes selfie files when removing an outfit', async () => {
    const outfit = {
      id: 1,
      owner: { id: 7 },
      selfie: { fileName: 'selfie.webp' },
    } as unknown as Outfit;
    outfitRepository.findOne.mockResolvedValue(outfit);

    await service.remove(1, 7);

    expect(fileService.delete).toHaveBeenCalledWith('selfie.webp');
    expect(fileService.delete).toHaveBeenCalledWith('selfie-nobg.webp');
    expect(fileService.delete).toHaveBeenCalledWith('selfie-nobg-full.webp');
    expect(em.removeAndFlush).toHaveBeenCalledWith(outfit);
  });
});
