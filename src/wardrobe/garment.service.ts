import { EntityRepository, FilterQuery } from '@mikro-orm/core';
import { InjectRepository } from '@mikro-orm/nestjs';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';
import { Garment } from '../dal/entity/garment.entity';
import { File } from '../dal/entity/file.entity';
import { OutfitCalendar } from '../dal/entity/outfit-calendar.entity';
import { User } from '../dal/entity/user.entity';
import { FileService } from '../file/file-service.abstract';
import { MultipartFile } from '@fastify/multipart';
import { CreateGarmentDto } from './dto/create-garment.dto';
import { UpdateGarmentDto } from './dto/update-garment.dto';
import { SearchGarmentDto } from './dto/search-garment.dto';
import { GarmentCategory } from './garment-category.enum';
import { GarmentColor } from './garment-color.enum';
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
    @InjectRepository(OutfitCalendar)
    private readonly calendarRepository: EntityRepository<OutfitCalendar>,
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
    const searchConditions: FilterQuery<Garment> = {
      ...(dto.category ? { category: dto.category } : {}),
      ...(dto.color ? { color: dto.color } : {}),
      ...(normalizedSize ? { size: normalizedSize } : {}),
      ...(dto.archived !== 'true' ? { archived: false } : {}),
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

    const ownerCondition: FilterQuery<Garment> =
      userId != null
        ? { owner: { id: viewOwner != null && viewOwner !== userId ? viewOwner : userId } }
        : { owner: null };

    const orderBy = this.resolveOrderBy(dto.sort);
    const garments = await this.garmentRepository.find(
      { ...ownerCondition, ...searchConditions },
      { populate: ['photo'], orderBy },
    );

    if (
      dto.sort === 'most_worn' ||
      dto.sort === 'least_worn' ||
      dto.sort === 'last_worn_desc' ||
      dto.sort === 'last_worn_asc'
    ) {
      const wearStats = await this.getGarmentWearStats(
        userId != null ? (viewOwner != null && viewOwner !== userId ? viewOwner : userId) : undefined,
      );
      const isCount = dto.sort === 'most_worn' || dto.sort === 'least_worn';
      const dir = dto.sort === 'most_worn' || dto.sort === 'last_worn_desc' ? -1 : 1;
      garments.sort((a, b) => {
        const aStat = wearStats.get(a.id);
        const bStat = wearStats.get(b.id);
        const aVal = isCount ? (aStat?.count ?? 0) : (aStat?.lastWornMs ?? 0);
        const bVal = isCount ? (bStat?.count ?? 0) : (bStat?.lastWornMs ?? 0);
        const diff = aVal - bVal;
        return diff !== 0 ? diff * dir : b.id - a.id;
      });
      for (const g of garments) {
        const stat = wearStats.get(g.id);
        (g as Garment & { sortLabel?: string }).sortLabel = isCount
          ? this.formatWearCount(stat?.count ?? 0)
          : this.formatLastWorn(stat?.lastWornMs);
      }
    } else if (dto.sort === 'cost_desc' || dto.sort === 'cost_asc') {
      this.sortByCost(garments, dto.sort === 'cost_desc' ? -1 : 1);
    } else if (dto.sort === 'cpw_desc' || dto.sort === 'cpw_asc') {
      const wearStats = await this.getGarmentWearStats(
        userId != null ? (viewOwner != null && viewOwner !== userId ? viewOwner : userId) : undefined,
      );
      this.sortByCostPerWear(garments, wearStats, dto.sort === 'cpw_desc' ? -1 : 1);
    } else if (dto.sort === 'brand_asc') {
      for (const g of garments) {
        (g as Garment & { sortLabel?: string }).sortLabel = g.brand?.trim() || 'No brand';
      }
    } else if (!dto.sort || dto.sort === 'acquired_desc' || dto.sort === 'acquired_asc') {
      for (const g of garments) {
        (g as Garment & { sortLabel?: string }).sortLabel = g.dateAquired
          ? `Acquired ${this.formatShortDate(g.dateAquired)}`
          : 'No purchase date';
      }
    }

    return garments;
  }

  private formatWearCount(count: number): string {
    if (count === 0) return 'Never worn';
    return count === 1 ? '1 wear' : `${count} wears`;
  }

  private formatLastWorn(ms?: number): string {
    if (!ms) return 'Never worn';
    return `Worn ${this.formatShortDate(new Date(ms))}`;
  }

  private formatShortDate(date: Date): string {
    return date.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  formatCost(cost: number): string {
    return `$${cost.toFixed(2)}`;
  }

  parseCost(raw: unknown): number | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw === 'string' && raw.trim() === '') return undefined;
    const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new BadRequestException('Cost must be a non-negative number');
    }
    return Math.round(parsed * 100) / 100;
  }

  private sortByCost(garments: Garment[], dir: 1 | -1): void {
    garments.sort((a, b) => {
      const aHas = a.cost != null;
      const bHas = b.cost != null;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (!aHas) return b.id - a.id;
      const diff = (a.cost! - b.cost!) * dir;
      return diff !== 0 ? diff : b.id - a.id;
    });
    for (const g of garments) {
      (g as Garment & { sortLabel?: string }).sortLabel =
        g.cost != null ? this.formatCost(g.cost) : 'No cost';
    }
  }

  private sortByCostPerWear(
    garments: Garment[],
    wearStats: Map<number, { count: number; lastWornMs: number }>,
    dir: 1 | -1,
  ): void {
    garments.sort((a, b) => {
      const aHas = a.cost != null;
      const bHas = b.cost != null;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (!aHas) return b.id - a.id;

      const aWears = wearStats.get(a.id)?.count ?? 0;
      const bWears = wearStats.get(b.id)?.count ?? 0;
      const aWorn = aWears > 0;
      const bWorn = bWears > 0;
      if (aWorn !== bWorn) {
        // Unworn items with a cost have highest effective CPW: first for desc, last for asc.
        return (aWorn ? -1 : 1) * dir;
      }
      if (!aWorn) {
        const costDiff = (a.cost! - b.cost!) * dir;
        return costDiff !== 0 ? costDiff : b.id - a.id;
      }
      const diff = (a.cost! / aWears - b.cost! / bWears) * dir;
      return diff !== 0 ? diff : b.id - a.id;
    });
    for (const g of garments) {
      const labelTarget = g as Garment & { sortLabel?: string };
      if (g.cost == null) {
        labelTarget.sortLabel = 'No cost';
        continue;
      }
      const wears = wearStats.get(g.id)?.count ?? 0;
      labelTarget.sortLabel =
        wears > 0
          ? `${this.formatCost(g.cost / wears)}/wear`
          : `${this.formatCost(g.cost)} · Never worn`;
    }
  }

  async getGarmentWearCount(
    garmentId: number,
    ownerId?: number,
  ): Promise<number> {
    const ownerFilter = ownerId != null ? { owner: { id: ownerId } } : { owner: null };
    return this.calendarRepository.count({
      ...ownerFilter,
      wornAt: { $ne: null },
      outfit: { garments: { id: garmentId } },
    });
  }

  private resolveOrderBy(sort?: string): Record<string, 'ASC' | 'DESC'> {
    switch (sort) {
      case 'acquired_asc':
        return { dateAquired: 'ASC', id: 'DESC' };
      case 'name_asc':
        return { name: 'ASC', id: 'DESC' };
      case 'name_desc':
        return { name: 'DESC', id: 'DESC' };
      case 'brand_asc':
        return { brand: 'ASC', name: 'ASC', id: 'DESC' };
      case 'category':
        return { category: 'ASC', name: 'ASC', id: 'DESC' };
      case 'acquired_desc':
      default:
        return { dateAquired: 'DESC', id: 'DESC' };
    }
  }

  private async getGarmentWearStats(
    ownerId?: number,
  ): Promise<Map<number, { count: number; lastWornMs: number }>> {
    const ownerFilter = ownerId != null ? { owner: { id: ownerId } } : { owner: null };
    const entries = await this.calendarRepository.find(
      { ...ownerFilter, wornAt: { $ne: null } },
      { populate: ['outfit.garments'] },
    );
    const stats = new Map<number, { count: number; lastWornMs: number }>();
    for (const entry of entries) {
      const outfit = entry.outfit?.getEntity();
      if (!outfit || !entry.wornAt) continue;
      const wornMs = entry.wornAt.getTime();
      for (const garment of outfit.garments.getItems()) {
        const prev = stats.get(garment.id);
        if (prev) {
          prev.count += 1;
          if (wornMs > prev.lastWornMs) prev.lastWornMs = wornMs;
        } else {
          stats.set(garment.id, { count: 1, lastWornMs: wornMs });
        }
      }
    }
    return stats;
  }

  async findOne(
    id: number,
    userId?: number,
    viewOwner?: number,
  ): Promise<Garment> {
    const garment = await this.garmentRepository.findOne(id, {
      populate: ['photo', 'outfits'],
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
      cost: this.parseCost(dto.cost),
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
    if ('cost' in dto) garment.cost = this.parseCost(dto.cost);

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
    await this.garmentRepository.getEntityManager().removeAndFlush(garment);
  }

  async archive(id: number, userId?: number): Promise<Garment> {
    const garment = await this.findOne(id, userId);
    garment.archived = !garment.archived;
    await this.garmentRepository.getEntityManager().flush();
    return garment;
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
