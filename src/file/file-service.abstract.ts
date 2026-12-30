import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MultipartFile } from '@fastify/multipart';
import { join } from 'path';
import sharp from 'sharp';
import { File } from 'src/dal/entity/file.entity';
import Stream, { Readable } from 'stream';
import { FileServiceInterface } from './file-service.interface';

@Injectable()
export abstract class FileService implements FileServiceInterface {
  public logger = new Logger(FileService.name);

  public watermark: Promise<Buffer<ArrayBufferLike>>;

  constructor(readonly configService: ConfigService) {}

  public nobgFileName(fileName: string): string {
    const extIndex = fileName.lastIndexOf('.');
    return extIndex === -1
      ? `${fileName}-nobg`
      : `${fileName.slice(0, extIndex)}-nobg${fileName.slice(extIndex)}`;
  }

  public nobgFullFileName(fileName: string): string {
    const extIndex = fileName.lastIndexOf('.');
    return extIndex === -1
      ? `${fileName}-nobg-full`
      : `${fileName.slice(0, extIndex)}-nobg-full${fileName.slice(extIndex)}`;
  }

  async getNobgVariant(fileName: string): Promise<Readable | null> {
    const nobgName = this.nobgFileName(fileName);

    const existing = await this.get(nobgName).catch(() => undefined);
    if (existing) {
      return existing;
    }

    return null;
  }

  async getNobgFullVariant(fileName: string): Promise<Readable | null> {
    const fullName = this.nobgFullFileName(fileName);
    const existing = await this.get(fullName).catch(() => undefined);
    if (existing) {
      return existing;
    }
    return this.getNobgVariant(fileName);
  }

  abstract storeImageFromFileUpload(
    upload: MultipartFile | undefined,
    userId: any,
    fileName?: string,
  ): Promise<File>;
  abstract copyImage(
    sourceFileName: string,
    userId?: number,
    rotation?: number,
  ): Promise<File | undefined>;
  abstract delete(fileName: string): Promise<void>;

  async storeNobgVariantFromStream(
    stream: Readable,
    originalFileName: string,
  ): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const inputBuffer = Buffer.concat(chunks);

    const fullBuffer = await sharp(inputBuffer)
      .resize(1080, 1080, {
        fit: sharp.fit.inside,
        withoutEnlargement: true,
      })
      .webp({ quality: 100 })
      .toBuffer();

    const croppedBuffer = await this.cropToForegroundSquare(fullBuffer);

    const nobgName = this.nobgFileName(originalFileName);
    const nobgFullName = this.nobgFullFileName(originalFileName);

    await Promise.all([
      this.store(nobgFullName, Readable.from(fullBuffer)),
      this.store(nobgName, Readable.from(croppedBuffer)),
    ]);
  }

  private async cropToForegroundSquare(buffer: Buffer): Promise<Buffer> {
    try {
      const { data, info } = await sharp(buffer)
        .ensureAlpha()
        .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 10 })
        .toBuffer({ resolveWithObject: true });

      if (!info.width || !info.height) {
        return buffer;
      }

      const maxDim = Math.max(info.width, info.height);
      const pad = Math.round(maxDim * 0.05);
      const targetSize = Math.min(1080, maxDim + pad * 2);

      return await sharp(data)
        .resize(targetSize, targetSize, {
          fit: sharp.fit.contain,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
        .webp({ quality: 100 })
        .toBuffer();
    } catch {
      return buffer;
    }
  }

  /**
   * Stores a rotated copy of an existing nobg variant under the nobg name
   * derived from `newOriginalFileName`. No-op if the source has no nobg variant.
   */
  async rotateNobgVariant(
    sourceFileName: string,
    newOriginalFileName: string,
    rotation: number,
  ): Promise<void> {
    const source = await this.getNobgVariant(sourceFileName);
    if (!source) return;
    const transformer = sharp()
      .rotate(rotation)
      .webp({ quality: 100 })
      .resize(1080, 1080, { fit: sharp.fit.inside });
    const passThrough = new Stream.PassThrough();
    const storePromise = this.store(
      this.nobgFileName(newOriginalFileName),
      passThrough,
    );
    source.on('error', (err) => passThrough.destroy(err));
    transformer.on('error', (err) => passThrough.destroy(err));
    source.pipe(transformer).pipe(passThrough);
    await storePromise;
  }

  abstract deleteById(fileId: any, userId: any): Promise<any>;
  abstract get(fileName: string): Promise<Readable | undefined>;
  abstract getByShareableId(shareableId: string): Promise<Readable | undefined>;
  protected abstract store(fileName: string, stream: Readable): Promise<void>;

  async getWatermark() {
    return sharp(
      join(
        process.cwd(),
        'public',
        'assets',
        this.configService.getOrThrow('ICON_NAME'),
      ),
    )
      .resize(150, 150)
      .extend({
        top: 0,
        bottom: 20,
        left: 20,
        right: 0,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .composite([
        {
          input: Buffer.from([0, 0, 0, 200]),
          raw: {
            width: 1,
            height: 1,
            channels: 4,
          },
          tile: true,
          blend: 'dest-in',
        },
      ])
      .toBuffer();
  }

  async watermarkImage(
    fileStream: Stream.Readable | undefined,
  ): Promise<Readable | undefined> {
    const watermark = await this.getWatermark();
    return fileStream?.pipe(
      sharp()
        .jpeg()
        .resize(1080, 1080, { fit: sharp.fit.inside })
        .composite([{ input: watermark, gravity: 'southwest' }]),
    );
  }
}
