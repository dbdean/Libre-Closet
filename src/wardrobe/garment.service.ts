import { EntityRepository, FilterQuery } from '@mikro-orm/core';
import { InjectRepository } from '@mikro-orm/nestjs';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';
import { Garment } from '../dal/entity/garment.entity';
import {
  GarmentStatusAction,
  GarmentStatusHistory,
} from '../dal/entity/garment-status-history.entity';
import { File } from '../dal/entity/file.entity';
import { User } from '../dal/entity/user.entity';
import { FileService } from '../file/file-service.abstract';
import { MultipartFile } from '@fastify/multipart';
import { CreateGarmentDto } from './dto/create-garment.dto';
import { UpdateGarmentDto } from './dto/update-garment.dto';
import { SearchGarmentDto } from './dto/search-garment.dto';
import { GarmentCategory } from './garment-category.enum';
import { GarmentColor } from './garment-color.enum';
import { ArchiveReason } from './archive-reason.enum';
import { RemovalReason } from './removal-reason.enum';
import { WardrobeShareService } from '../wardrobe-share/wardrobe-share.service';

const CANONICAL_SIZES = [
  'XX-Small',
  'X-Small',
  'Small',
  'Medium',
  'Large',
  'X-Large',
  'XX-Large',
  '3X-Large',
  '4X-Large',
  '5X-Large',
];

@Injectable()
export class GarmentService {
  private readonly logger = new Logger(GarmentService.name);

  constructor(
    @InjectRepository(Garment)
    private readonly garmentRepository: EntityRepository<Garment>,
    @InjectRepository(GarmentStatusHistory)
    private readonly historyRepository: EntityRepository<GarmentStatusHistory>,
    @InjectRepository(User)
    private readonly userRepository: EntityRepository<User>,
    private readonly fileService: FileService,
    private readonly shareService: WardrobeShareService,
  ) {}

  resolveCategoryLabel(value: string, i18n: I18nContext): string {
    const normalized = value.toLowerCase();
    if ((Object.values(GarmentCategory) as string[]).includes(normalized)) {
      return i18n.t(`lang.CATEGORY_${normalized.toUpperCase()}`);
    }
    return value;
  }

  resolveColorLabel(value: string, i18n: I18nContext): string {
    const normalized = value.toLowerCase();
    if ((Object.values(GarmentColor) as string[]).includes(normalized)) {
      return i18n.t(`lang.COLOR_${normalized.toUpperCase()}`);
    }
    return value;
  }

  resolveColorLabels(value: string | undefined, i18n: I18nContext): string {
    if (!value) return '';
    return value
      .split(',')
      .map((color) => this.resolveColorLabel(color.trim(), i18n))
      .filter(Boolean)
      .join(', ');
  }

  async findAll(
    userId?: number,
    dto: SearchGarmentDto = {},
    viewOwner?: number,
  ): Promise<Garment[]> {
    const normalizedSize = this.normalizeSize(dto.size);
    const validArchiveReason = this.parseArchiveReason(dto.archiveReason);
    const validRemovalReason = this.parseRemovalReason(dto.removalReason);
    const statusConditions: FilterQuery<Garment> = validRemovalReason
      ? { removed: true, removalReason: validRemovalReason }
      : validArchiveReason
        ? { archived: true, removed: false, archiveReason: validArchiveReason }
        : {
            ...(dto.archived !== 'true' ? { archived: false } : {}),
            ...(dto.removed !== 'true' ? { removed: false } : {}),
          };
    const searchConditions: FilterQuery<Garment> = {
      ...(dto.category ? { category: dto.category } : {}),
      ...(dto.color ? { color: dto.color } : {}),
      ...(normalizedSize ? { size: normalizedSize } : {}),
      ...statusConditions,
      ...(dto.keyword
        ? {
            $or: [
              { name: { $like: `%${dto.keyword}%` } },
              { notes: { $like: `%${dto.keyword}%` } },
              { brand: { $like: `%${dto.keyword}%` } },
            ],
          }
        : {}),
    };

    if (userId != null) {
      if (viewOwner != null && viewOwner !== userId) {
        return this.garmentRepository.find(
          { owner: { id: viewOwner }, ...searchConditions },
          { populate: ['photo'], orderBy: { id: 'DESC' } },
        );
      }
      return this.garmentRepository.find(
        { owner: { id: userId }, ...searchConditions },
        { populate: ['photo'], orderBy: { id: 'DESC' } },
      );
    }
    // AUTH_ENABLED=false: only return garments that belong to no user
    return this.garmentRepository.find(
      { owner: null, ...searchConditions },
      { populate: ['photo'], orderBy: { id: 'DESC' } },
    );
  }

  async findOne(
    id: number,
    userId?: number,
    viewOwner?: number,
  ): Promise<Garment> {
    const garment = await this.garmentRepository.findOne(id, {
      populate: ['photo', 'outfits', 'statusHistory'],
    });
    if (!garment) throw new NotFoundException('Garment not found');
    if (userId != null) {
      if (garment.owner?.id === userId) return garment;
      if (viewOwner != null && garment.owner?.id === viewOwner) {
        if (await this.shareService.canView(userId, viewOwner)) {
          return garment;
        }
      }
      throw new ForbiddenException();
    } else {
      if (garment.owner != null) throw new ForbiddenException();
    }
    return garment;
  }

  async findOneByShareableId(shareableId: string): Promise<Garment> {
    const garment = await this.garmentRepository.findOne(
      { shareableId },
      { populate: ['photo'] },
    );
    if (!garment) throw new NotFoundException('Garment not found');
    return garment;
  }

  async create(dto: CreateGarmentDto, userId?: number): Promise<Garment> {
    let photo: File | undefined = undefined;
    if (dto.files) {
      for await (const file of dto.files) {
        if (file.fieldname === 'photo') {
          photo = await this.fileService.storeImageFromFileUpload(file, userId);
        } else {
          file.file.resume();
        }
      }
    }

    const garment = this.garmentRepository.create({
      name: dto.name,
      category: dto.category,
      brand: dto.brand,
      color: dto.color,
      size: this.normalizeSize(dto.size),
      notes: dto.notes,
      washingDetails: dto.washingDetails,
      dateAquired: dto.dateAquired ? new Date(dto.dateAquired) : undefined,
      photo: photo ?? undefined,
    });

    if (userId != null) {
      const user = await this.userRepository.findOneOrFail(userId);
      garment.owner = user as any;
    }

    await this.garmentRepository.getEntityManager().persistAndFlush(garment);
    return garment;
  }

  async clone(
    sourceId: number,
    dto: {
      name?: string;
      category: string;
      brand?: string;
      color?: string;
      size?: string;
      notes?: string;
    },
    userId?: number,
  ): Promise<Garment> {
    const source = await this.garmentRepository.findOne(sourceId, {
      populate: ['photo'],
    });
    if (!source) throw new NotFoundException('Garment not found');

    let photo: File | undefined;
    if (source.photo?.fileName) {
      photo = await this.fileService.copyImage(source.photo.fileName, userId);
      if (photo) {
        const nobgSourceName = this.fileService.nobgFileName(
          source.photo.fileName,
        );
        const nobgStream = await this.fileService
          .get(nobgSourceName)
          .catch(() => undefined);
        if (nobgStream) {
          await this.fileService
            .storeNobgVariantFromStream(nobgStream, photo.fileName)
            .catch((err) => this.logger.warn(err));
        }
      }
    }

    const garment = this.garmentRepository.create({
      name: dto.name,
      category: dto.category,
      brand: dto.brand,
      color: dto.color as any,
      size: this.normalizeSize(dto.size),
      notes: dto.notes,
      photo: photo ?? undefined,
    });

    if (userId != null) {
      const user = await this.userRepository.findOneOrFail(userId);
      garment.owner = user as any;
    }

    await this.garmentRepository.getEntityManager().persistAndFlush(garment);
    return garment;
  }

  async findAvailableFilters(userId?: number): Promise<{
    brands: string[];
    sizes: string[];
    categories: string[];
  }> {
    const where = userId != null ? { owner: { id: userId } } : { owner: null };
    const garments = await this.garmentRepository.find(where);

    const brands = [
      ...new Set(garments.map((g) => g.brand).filter(Boolean) as string[]),
    ].sort();
    const allSizes = [
      ...new Set(garments.map((g) => g.size).filter(Boolean) as string[]),
    ];
    const sizes = allSizes.sort((a, b) => {
      const ai = CANONICAL_SIZES.indexOf(a);
      const bi = CANONICAL_SIZES.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });

    const categories = [
      ...new Set(garments.map((g) => g.category).filter(Boolean)),
    ].sort();

    return { brands, sizes, categories };
  }

  async update(
    id: number,
    dto: UpdateGarmentDto,
    userId?: number,
    requestingUserId?: number,
  ): Promise<Garment> {
    let photo: File | undefined;
    if (dto.files) {
      // Process file uploads BEFORE any async DB operations.
      // @fastify/multipart yields live streams; if a stream isn't consumed,
      // the parser backpressures and the async iterator hangs. Each file's
      // pipeline must be started (not awaited) inside the loop so busboy can
      // advance to the next part.
      //
      // IMPORTANT: photo and nobgPhoto pipelines must be started concurrently,
      // not sequentially. Both come from the same multipart request body —
      // awaiting one before starting the other would hang the iterator.
      let photoPromise: Promise<File> | undefined;
      let nobgPromise: Promise<void> | undefined;
      const photoFileName = `${randomUUID()}.webp`;

      for await (const file of dto.files) {
        if (file.fieldname === 'photo') {
          photoPromise = this.fileService.storeImageFromFileUpload(
            file,
            userId,
            photoFileName,
          );
        } else if (file.fieldname === 'nobgPhoto') {
          nobgPromise = this.fileService.storeNobgVariantFromStream(
            file.file,
            photoFileName,
          );
        } else {
          file.file.resume();
        }
      }

      if (photoPromise) {
        [photo] = await Promise.all([
          photoPromise,
          nobgPromise ?? Promise.resolve(),
        ]);
      }
    }

    const garment = await this.findOne(id, requestingUserId, userId);

    if (photo) {
      await this.deleteOldPhoto(garment);
      garment.photo = photo as any;
    }

    garment.name = dto.name ?? garment.name;
    garment.category = dto.category ?? garment.category;
    if ('brand' in dto) garment.brand = dto.brand;
    if ('color' in dto) garment.color = dto.color;
    if ('size' in dto) garment.size = this.normalizeSize(dto.size);
    if ('notes' in dto) garment.notes = dto.notes;
    if ('washingDetails' in dto) garment.washingDetails = dto.washingDetails;
    if ('dateAquired' in dto)
      garment.dateAquired = dto.dateAquired
        ? new Date(dto.dateAquired)
        : undefined;
    if ('archiveReason' in dto && garment.archived) {
      garment.archiveReason = this.parseArchiveReason(dto.archiveReason);
    }
    if ('archivedAt' in dto && garment.archived) {
      garment.archivedAt = dto.archivedAt ? new Date(dto.archivedAt) : undefined;
    }
    if ('removalReason' in dto && garment.removed) {
      garment.removalReason = this.parseRemovalReason(dto.removalReason);
    }
    if ('removedAt' in dto && garment.removed) {
      garment.removedAt = dto.removedAt ? new Date(dto.removedAt) : undefined;
    }

    await this.garmentRepository.getEntityManager().flush();
    return garment;
  }

  private async deleteOldPhoto(garment: Garment) {
    const oldFileName = garment.photo?.fileName;
    if (oldFileName) {
      await this.fileService
        .delete(oldFileName)
        .catch((err) => this.logger.warn(err));
      const nobgFileName = this.fileService.nobgFileName(oldFileName);
      await this.fileService
        .delete(nobgFileName)
        .catch((err) => this.logger.warn(err));
    }
  }

  async updateNobg(
    id: number,
    nobgPhoto: MultipartFile | undefined,
    userId?: number,
    requestingUserId?: number,
  ): Promise<void> {
    const garment = await this.findOne(id, requestingUserId, userId);
    if (!garment.photo?.fileName) return;
    await this.streamNobgIfPresent(nobgPhoto, garment.photo.fileName);
  }

  /**
   * Rotates the garment photo (and its nobg variant) by a multiple of 90°.
   * Writes new files rather than overwriting, since /file/:name is served
   * with an immutable one-year cache.
   */
  async rotatePhoto(
    id: number,
    degrees: number,
    userId?: number,
    requestingUserId?: number,
  ): Promise<void> {
    if (![90, 180, 270].includes(degrees)) {
      throw new BadRequestException('Rotation must be 90, 180 or 270');
    }
    const garment = await this.findOne(id, requestingUserId, userId);
    const oldFileName = garment.photo?.fileName;
    if (!oldFileName) return;
    const rotated = await this.fileService.copyImage(
      oldFileName,
      userId,
      degrees,
    );
    if (!rotated) throw new NotFoundException('Photo not found');
    await this.fileService.rotateNobgVariant(
      oldFileName,
      rotated.fileName,
      degrees,
    );
    await this.deleteOldPhoto(garment);
    garment.photo = rotated as any;
    await this.garmentRepository.getEntityManager().flush();
  }

  private streamNobgIfPresent(
    nobgPhoto: MultipartFile | undefined,
    photoFileName: string,
  ): Promise<void> {
    if (!nobgPhoto) return Promise.resolve();
    const fileStream = nobgPhoto.file;
    return this.fileService.storeNobgVariantFromStream(
      fileStream,
      photoFileName,
    );
  }

  async remove(id: number, userId?: number): Promise<void> {
    const garment = await this.findOne(id, userId);
    if (garment.outfits.length > 0) {
      throw new ConflictException(
        'Garment is used in an outfit and must be removed instead of deleted',
      );
    }
    await this.deleteOldPhoto(garment);
    await this.garmentRepository.getEntityManager().removeAndFlush(garment);
  }

  async archive(
    id: number,
    userId?: number,
    reason?: ArchiveReason,
    occurredAt?: Date,
    note?: string,
  ): Promise<Garment> {
    const garment = await this.findOne(id, userId);
    if (garment.removed) {
      throw new BadRequestException(
        'Cannot archive a removed garment; restore it first',
      );
    }
    const eventDate = occurredAt ?? new Date();
    const cleanNote = note?.trim() || undefined;
    if (garment.archived) {
      garment.archived = false;
      garment.archiveReason = undefined;
      garment.archivedAt = undefined;
      this.recordHistory(
        garment,
        GarmentStatusAction.UNARCHIVED,
        undefined,
        cleanNote,
        eventDate,
      );
    } else {
      garment.archived = true;
      garment.archiveReason = reason;
      garment.archivedAt = eventDate;
      this.recordHistory(
        garment,
        GarmentStatusAction.ARCHIVED,
        reason,
        cleanNote,
        eventDate,
      );
    }
    await this.garmentRepository.getEntityManager().flush();
    return garment;
  }

  async removeFromWardrobe(
    id: number,
    userId?: number,
    reason?: RemovalReason,
    occurredAt?: Date,
    note?: string,
  ): Promise<Garment> {
    const garment = await this.findOne(id, userId);
    const eventDate = occurredAt ?? new Date();
    const cleanNote = note?.trim() || undefined;
    if (garment.removed) {
      garment.removed = false;
      garment.removalReason = undefined;
      garment.removedAt = undefined;
      this.recordHistory(
        garment,
        GarmentStatusAction.RESTORED,
        undefined,
        cleanNote,
        eventDate,
      );
    } else {
      garment.removed = true;
      garment.removalReason = reason;
      garment.removedAt = eventDate;
      garment.archived = false;
      garment.archiveReason = undefined;
      garment.archivedAt = undefined;
      this.recordHistory(
        garment,
        GarmentStatusAction.REMOVED,
        reason,
        cleanNote,
        eventDate,
      );
    }
    await this.garmentRepository.getEntityManager().flush();
    return garment;
  }

  private recordHistory(
    garment: Garment,
    action: GarmentStatusAction,
    reason: string | undefined,
    note: string | undefined,
    occurredAt: Date,
  ): void {
    const entry = this.historyRepository.create({
      garment: garment as any,
      action,
      reason,
      note,
      occurredAt,
      createdAt: new Date(),
    });
    this.historyRepository.getEntityManager().persist(entry);
  }

  parseArchiveReason(input?: string): ArchiveReason | undefined {
    if (!input) return undefined;
    const valid = Object.values(ArchiveReason) as string[];
    return valid.includes(input) ? (input as ArchiveReason) : undefined;
  }

  parseRemovalReason(input?: string): RemovalReason | undefined {
    if (!input) return undefined;
    const valid = Object.values(RemovalReason) as string[];
    return valid.includes(input) ? (input as RemovalReason) : undefined;
  }

  resolveArchiveReasonLabel(
    reason: ArchiveReason | string | undefined,
    i18n: I18nContext,
  ): string | undefined {
    if (!reason) return undefined;
    const keyMap: Record<ArchiveReason, string> = {
      [ArchiveReason.IN_STORAGE]: 'lang.ARCHIVE_REASON_IN_STORAGE',
      [ArchiveReason.LENT_OUT]: 'lang.ARCHIVE_REASON_LENT_OUT',
      [ArchiveReason.WISHLIST]: 'lang.ARCHIVE_REASON_WISHLIST',
      [ArchiveReason.IN_REPAIR]: 'lang.ARCHIVE_REASON_IN_REPAIR',
      [ArchiveReason.OTHER]: 'lang.ARCHIVE_REASON_OTHER',
    };
    const key = keyMap[reason as ArchiveReason];
    return key ? i18n.t(key) : reason;
  }

  resolveRemovalReasonLabel(
    reason: RemovalReason | string | undefined,
    i18n: I18nContext,
  ): string | undefined {
    if (!reason) return undefined;
    const keyMap: Record<RemovalReason, string> = {
      [RemovalReason.SOLD]: 'lang.REMOVAL_REASON_SOLD',
      [RemovalReason.GIVEN_AWAY]: 'lang.REMOVAL_REASON_GIVEN_AWAY',
      [RemovalReason.DONATED]: 'lang.REMOVAL_REASON_DONATED',
      [RemovalReason.DISPOSED]: 'lang.REMOVAL_REASON_DISPOSED',
      [RemovalReason.LOST]: 'lang.REMOVAL_REASON_LOST',
      [RemovalReason.OTHER]: 'lang.REMOVAL_REASON_OTHER',
    };
    const key = keyMap[reason as RemovalReason];
    return key ? i18n.t(key) : reason;
  }

  resolveHistoryReasonLabel(
    action: GarmentStatusAction | string,
    reason: string | undefined,
    i18n: I18nContext,
  ): string | undefined {
    if (!reason) return undefined;
    if (action === GarmentStatusAction.REMOVED) {
      return this.resolveRemovalReasonLabel(reason, i18n);
    }
    if (action === GarmentStatusAction.ARCHIVED) {
      return this.resolveArchiveReasonLabel(reason, i18n);
    }
    return reason;
  }

  private normalizeSize(input?: string): string | undefined {
    if (!input) return undefined;
    const s = input
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '');
    if (['xxxxxl', '5xl', '5xlarge', 'xxxxxlarge'].includes(s))
      return '5X-Large';
    if (['xxxxl', '4xl', '4xlarge', 'xxxxlarge'].includes(s)) return '4X-Large';
    if (['xxxl', '3xl', '3xlarge', 'xxxlarge'].includes(s)) return '3X-Large';
    if (['xxl', '2xl', '2xlarge', 'xxlarge'].includes(s)) return 'XX-Large';
    if (['xl', 'xlarge'].includes(s)) return 'X-Large';
    if (['l', 'large'].includes(s)) return 'Large';
    if (['m', 'medium'].includes(s)) return 'Medium';
    if (['s', 'small'].includes(s)) return 'Small';
    if (['xs', 'xsmall'].includes(s)) return 'X-Small';
    if (['xxs', '2xs', '2xsmall', 'xxsmall'].includes(s)) return 'XX-Small';
    return input.trim();
  }
}
