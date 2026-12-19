import sharp from 'sharp';
import { Readable } from 'stream';
import { FileService } from './file-service.abstract';

class TestFileService extends FileService {
  public stored = new Map<string, Buffer>();

  async storeImageFromFileUpload(): Promise<any> {
    throw new Error('not implemented');
  }
  async copyImage(): Promise<any> {
    throw new Error('not implemented');
  }
  async delete(): Promise<void> {}
  async deleteById(): Promise<any> {}
  async get(fileName: string): Promise<Readable | undefined> {
    const buf = this.stored.get(fileName);
    return buf ? Readable.from(buf) : undefined;
  }
  async getByShareableId(): Promise<Readable | undefined> {
    return undefined;
  }
  protected async store(fileName: string, stream: Readable): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    this.stored.set(fileName, Buffer.concat(chunks));
  }
}

describe('FileService foreground cropping', () => {
  it('stores both full uncropped mask and foreground-cropped square nobg', async () => {
    const service = new TestFileService({ getOrThrow: jest.fn() } as any);

    // 200x200 transparent canvas with a 40x60 opaque rectangle at (20, 30).
    const foreground = await sharp({
      create: {
        width: 40,
        height: 60,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const fullSquare = await sharp({
      create: {
        width: 200,
        height: 200,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([{ input: foreground, left: 20, top: 30 }])
      .png()
      .toBuffer();

    await service.storeNobgVariantFromStream(
      Readable.from(fullSquare),
      'test.webp',
    );

    const fullStored = service.stored.get('test-nobg-full.webp');
    const croppedStored = service.stored.get('test-nobg.webp');
    expect(fullStored).toBeDefined();
    expect(croppedStored).toBeDefined();

    const fullMeta = await sharp(fullStored!).metadata();
    const croppedMeta = await sharp(croppedStored!).metadata();

    expect(fullMeta.width).toBe(200);
    expect(fullMeta.height).toBe(200);
    // 60px maxDim + 2 * round(60 * 0.05) = 66x66 square
    expect(croppedMeta.width).toBe(66);
    expect(croppedMeta.height).toBe(66);
  });

  it('applies manual square crop to nobg while preserving full uncropped mask', async () => {
    const service = new TestFileService({ getOrThrow: jest.fn() } as any);

    const fullSquare = await sharp({
      create: {
        width: 200,
        height: 200,
        channels: 4,
        background: { r: 0, g: 128, b: 255, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    await service.storeNobgVariantFromStream(
      Readable.from(fullSquare),
      'manual.webp',
      { x: 0.25, y: 0.1, size: 0.5 },
    );

    const fullMeta = await sharp(
      service.stored.get('manual-nobg-full.webp')!,
    ).metadata();
    const croppedMeta = await sharp(
      service.stored.get('manual-nobg.webp')!,
    ).metadata();

    expect(fullMeta.width).toBe(200);
    expect(fullMeta.height).toBe(200);
    expect(croppedMeta.width).toBe(100);
    expect(croppedMeta.height).toBe(100);
  });
});
