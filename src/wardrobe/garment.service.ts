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

  private buildFieldFilterConditions(
    field: 'category' | 'color' | 'size',
    raw: string | string[] | undefined,
    nullable: boolean,
    normalize?: (v: string) => string | undefined,
  ): FilterQuery<Garment>[] {
    if (!raw) return [];
    const items = (Array.isArray(raw) ? raw : [raw])
      .map((s) => s.trim())
      .filter(Boolean);
    const includes: string[] = [];
    const excludes: string[] = [];
    let includeNone = false;
    let excludeNone = false;
    for (const item of items) {
      const negated = item.startsWith('!');
      const rawVal = negated ? item.slice(1).trim() : item;
      if (!rawVal) continue;
      if (rawVal === '__none__') {
        if (negated) excludeNone = true;
        else includeNone = true;
        continue;
      }
      const val = normalize ? normalize(rawVal) : rawVal;
      if (!val) continue;
      if (negated) {
        excludes.push(val);
      } else {
        includes.push(val);
      }
    }
    const conditions: FilterQuery<Garment>[] = [];
    if (includeNone) {
      conditions.push({
        $or: [{ [field]: null }, { [field]: '' }],
      } as FilterQuery<Garment>);
    }
    if (excludeNone) {
      conditions.push({
        $and: [{ [field]: { $ne: null } }, { [field]: { $ne: '' } }],
      } as FilterQuery<Garment>);
    }
    if (includes.length === 1) {
      conditions.push({ [field]: includes[0] } as FilterQuery<Garment>);
    } else if (includes.length > 1) {
      conditions.push({ [field]: { $in: includes } } as FilterQuery<Garment>);
    }
    if (excludes.length > 0) {
      if (nullable) {
        conditions.push({
          $or: [{ [field]: null }, { [field]: { $nin: excludes } }],
        } as FilterQuery<Garment>);
      } else {
        conditions.push({
          [field]: { $nin: excludes },
        } as FilterQuery<Garment>);
      }
    }
    return conditions;
  }

  private buildSearchWhere(
    userId?: number,
    dto: SearchGarmentDto = {},
    viewOwner?: number,
  ): FilterQuery<Garment> {
    const fieldConditions: FilterQuery<Garment>[] = [
      ...this.buildFieldFilterConditions('category', dto.category, false),
      ...this.buildFieldFilterConditions('color', dto.color, true),
      ...this.buildFieldFilterConditions('size', dto.size, true, (v) =>
        this.normalizeSize(v),
      ),
    ];

    const searchConditions: FilterQuery<Garment> = {
      ...(dto.archived !== 'true' ? { archived: false } : {}),
      ...(fieldConditions.length > 0 ? { $and: fieldConditions } : {}),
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
        ? {
            owner: {
              id: viewOwner != null && viewOwner !== userId ? viewOwner : userId,
            },
          }
        : { owner: null };

    return { ...ownerCondition, ...searchConditions };
  }

  private keepExcludedValues(raw?: string | string[]): string[] | undefined {
    if (!raw) return undefined;
    const items = (Array.isArray(raw) ? raw : [raw])
      .map((s) => s.trim())
      .filter((s) => s.startsWith('!'));
    return items.length > 0 ? items : undefined;
  }

  async findAll(
    userId?: number,
    dto: SearchGarmentDto = {},
    viewOwner?: number,
  ): Promise<Garment[]> {
    return this.garmentRepository.find(
      this.buildSearchWhere(userId, dto, viewOwner),
      { populate: ['photo'], orderBy: { id: 'DESC' } },
    );
  }

  /**
   * Compute available filter values for each facet given the active selection.
   * Each facet drops its own included values (while keeping its excluded values
   * and all other active filters) so the user can switch between compatible values.
   */
  async findAvailableFiltersForQuery(
    userId?: number,
    dto: SearchGarmentDto = {},
    viewOwner?: number,
  ): Promise<{
    categories: string[];
    colors: string[];
    hasNoColor: boolean;
    sizes: string[];
    hasNoSize: boolean;
  }> {
    const queryCache = new Map<string, Promise<Garment[]>>();
    const fetchForDto = (facetDto: SearchGarmentDto): Promise<Garment[]> => {
      const key = JSON.stringify([
        facetDto.keyword ?? '',
        facetDto.archived ?? '',
        facetDto.category ?? '',
        facetDto.color ?? '',
        facetDto.size ?? '',
      ]);
      let promise = queryCache.get(key);
      if (!promise) {
        promise = this.garmentRepository.find(
          this.buildSearchWhere(userId, facetDto, viewOwner),
        );
        queryCache.set(key, promise);
      }
      return promise;
    };

    const [catGarments, colorGarments, sizeGarments] = await Promise.all([
      fetchForDto({ ...dto, category: this.keepExcludedValues(dto.category) }),
      fetchForDto({ ...dto, color: this.keepExcludedValues(dto.color) }),
      fetchForDto({ ...dto, size: this.keepExcludedValues(dto.size) }),
    ]);

    const categories = [...new Set(catGarments.map((g) => g.category).filter(Boolean))];
    const colors = [
      ...new Set(colorGarments.map((g) => g.color).filter((c): c is string => Boolean(c))),
    ];
    const hasNoColor = colorGarments.some((g) => !g.color);
    const sizes = [
      ...new Set(sizeGarments.map((g) => g.size).filter((s): s is string => Boolean(s))),
    ];
    const hasNoSize = sizeGarments.some((g) => !g.size);

    return { categories, colors, hasNoColor, sizes, hasNoSize };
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

    const countBy = (values: (string | undefined)[]) => {
      const counts = new Map<string, number>();
      for (const v of values) {
        if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      return counts;
    };

    const brandCounts = countBy(garments.map((g) => g.brand));
    const brands = [...brandCounts.keys()].sort(
      (a, b) =>
        brandCounts.get(b)! - brandCounts.get(a)! || a.localeCompare(b),
    );

    const sizeCounts = countBy(garments.map((g) => g.size));
    const sizes = [...sizeCounts.keys()].sort((a, b) => {
      const countDiff = sizeCounts.get(b)! - sizeCounts.get(a)!;
      if (countDiff !== 0) return countDiff;
      const ai = CANONICAL_SIZES.indexOf(a);
      const bi = CANONICAL_SIZES.indexOf(b);
      if (ai === -1 && bi === -1) return a.localeCompare(b);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });

    const categoryCounts = countBy(garments.map((g) => g.category));
    const categories = [...categoryCounts.keys()].sort(
      (a, b) =>
        categoryCounts.get(b)! - categoryCounts.get(a)! || a.localeCompare(b),
    );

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
