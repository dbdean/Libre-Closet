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
import {
  OutfitStatusAction,
  OutfitStatusHistory,
} from '../dal/entity/outfit-status-history.entity';
import { OutfitArchiveReason } from './outfit-archive-reason.enum';
import { OutfitRemovalReason } from './outfit-removal-reason.enum';
import { File } from '../dal/entity/file.entity';
import { OutfitCalendar } from '../dal/entity/outfit-calendar.entity';
import { Tag } from '../dal/entity/tag.entity';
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
import {
  buildTagFilterConditions,
  groupTags,
  ParsedTag,
  parseTagStrings,
  TagGroup,
} from './tag.util';

export type { ParsedTag, TagGroup };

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
    @InjectRepository(Tag)
    private readonly tagRepository: EntityRepository<Tag>,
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

  parseTagStrings(raw?: string | string[]): ParsedTag[] {
    return parseTagStrings(raw);
  }

  async resolveOrCreateTags(
    raw: string | string[] | undefined,
    ownerId?: number,
  ): Promise<Tag[]> {
    const parsed = this.parseTagStrings(raw);
    if (parsed.length === 0) return [];

    const existing = await this.tagRepository.find(
      ownerId != null ? { owner: { id: ownerId } } : { owner: null },
    );
    const byKey = new Map<string, Tag>();
    for (const t of existing) {
      const key = `${(t.namespace ?? '').toLowerCase()}::${t.value.toLowerCase()}`;
      byKey.set(key, t);
    }

    let ownerRef: User | undefined;
    const resolved: Tag[] = [];
    for (const p of parsed) {
      const key = `${(p.namespace ?? '').toLowerCase()}::${p.value.toLowerCase()}`;
      let tag = byKey.get(key);
      if (!tag) {
        if (ownerId != null && !ownerRef) {
          ownerRef = await this.userRepository.findOneOrFail(ownerId);
        }
        tag = this.tagRepository.create({
          namespace: p.namespace,
          value: p.value,
          owner: ownerRef as any,
        });
        byKey.set(key, tag);
      }
      resolved.push(tag);
    }
    return resolved;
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
    const validArchiveReason = this.parseArchiveReason(dto.archiveReason);
    const validRemovalReason = this.parseRemovalReason(dto.removalReason);
    const archivedFilter: FilterQuery<Garment> =
      dto.archived === 'true'
        ? { archived: true }
        : dto.archived === 'all'
          ? {}
          : { archived: false };
    const removedFilter: FilterQuery<Garment> =
      dto.removed === 'true'
        ? { removed: true }
        : dto.removed === 'all'
          ? {}
          : { removed: false };
    const statusConditions: FilterQuery<Garment> = validRemovalReason
      ? { removed: true, removalReason: validRemovalReason }
      : validArchiveReason
        ? { archived: true, archiveReason: validArchiveReason, ...removedFilter }
        : { ...archivedFilter, ...removedFilter };
    const parsedTags = this.parseTagStrings(dto.tag);
    const andConditions: FilterQuery<Garment>[] = [
      ...this.buildFieldFilterConditions('category', dto.category, false),
      ...this.buildFieldFilterConditions('color', dto.color, true),
      ...this.buildFieldFilterConditions('size', dto.size, true, (v) =>
        this.normalizeSize(v),
      ),
      ...buildTagFilterConditions<Garment>(parsedTags),
    ];

    const searchConditions: FilterQuery<Garment> = {
      ...statusConditions,
      ...(andConditions.length > 0 ? { $and: andConditions } : {}),
      ...(dto.keyword
        ? {
            $or: [
              { name: { $like: `%${dto.keyword}%` } },
              { notes: { $like: `%${dto.keyword}%` } },
              { brand: { $like: `%${dto.keyword}%` } },
              { tags: { value: { $like: `%${dto.keyword}%` } } },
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

  private omitIncludedTagsForNamespace(
    raw: string | string[] | undefined,
    nsKey: string,
  ): string[] | undefined {
    const parsed = this.parseTagStrings(raw);
    const kept = parsed
      .filter((t) => t.negated || (t.namespace ?? '').toLowerCase() !== nsKey)
      .map((t) => {
        const base = t.namespace ? `${t.namespace}:${t.value}` : t.value;
        return t.negated ? `!${base}` : base;
      });
    return kept.length > 0 ? kept : undefined;
  }

  async findAll(
    userId?: number,
    dto: SearchGarmentDto = {},
    viewOwner?: number,
  ): Promise<Garment[]> {
    const orderBy = this.resolveOrderBy(dto.sort);
    const garments = await this.garmentRepository.find(
      this.buildSearchWhere(userId, dto, viewOwner),
      { populate: ['photo', 'tags'], orderBy },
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
    availableTags: string[];
    noneTagNamespaces: string[];
    archiveReasons: string[];
    removalReasons: string[];
  }> {
    const queryCache = new Map<string, Promise<Garment[]>>();
    const fetchForDto = (facetDto: SearchGarmentDto): Promise<Garment[]> => {
      const key = JSON.stringify([
        facetDto.keyword ?? '',
        facetDto.archived ?? '',
        facetDto.archiveReason ?? '',
        facetDto.removed ?? '',
        facetDto.removalReason ?? '',
        facetDto.category ?? '',
        facetDto.color ?? '',
        facetDto.size ?? '',
        facetDto.tag ?? '',
      ]);
      let promise = queryCache.get(key);
      if (!promise) {
        promise = this.garmentRepository.find(
          this.buildSearchWhere(userId, facetDto, viewOwner),
          { populate: ['tags'] },
        );
        queryCache.set(key, promise);
      }
      return promise;
    };

    const ownerId =
      userId != null
        ? viewOwner != null && viewOwner !== userId
          ? viewOwner
          : userId
        : undefined;
    const allTags = await this.tagRepository.find(
      ownerId != null ? { owner: { id: ownerId } } : { owner: null },
    );
    const namespaces = [...new Set(allTags.map((t) => t.namespace ?? ''))];

    const [
      catGarments,
      colorGarments,
      sizeGarments,
      archiveGarments,
      removalGarments,
      ...nsGarmentLists
    ] = await Promise.all([
      fetchForDto({ ...dto, category: this.keepExcludedValues(dto.category) }),
      fetchForDto({ ...dto, color: this.keepExcludedValues(dto.color) }),
      fetchForDto({ ...dto, size: this.keepExcludedValues(dto.size) }),
      fetchForDto({ ...dto, archived: 'true', archiveReason: undefined }),
      fetchForDto({ ...dto, removed: 'true', removalReason: undefined }),
      ...namespaces.map((ns) =>
        fetchForDto({
          ...dto,
          tag: this.omitIncludedTagsForNamespace(dto.tag, ns.toLowerCase()),
        }),
      ),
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
    const archiveReasons = [
      ...new Set(
        archiveGarments
          .map((g) => g.archiveReason)
          .filter((r): r is string => Boolean(r)),
      ),
    ];
    const removalReasons = [
      ...new Set(
        removalGarments
          .map((g) => g.removalReason)
          .filter((r): r is string => Boolean(r)),
      ),
    ];

    const availableTagsSet = new Set<string>();
    const noneTagNamespaces: string[] = [];
    namespaces.forEach((ns, idx) => {
      const nsKey = ns.toLowerCase();
      const garmentsForNs = nsGarmentLists[idx];
      let hasNone = false;
      for (const g of garmentsForNs) {
        let hasTagInNs = false;
        for (const t of g.tags.getItems()) {
          if ((t.namespace ?? '').toLowerCase() === nsKey) {
            hasTagInNs = true;
            availableTagsSet.add(t.namespace ? `${t.namespace}:${t.value}` : t.value);
          }
        }
        if (!hasTagInNs) hasNone = true;
      }
      if (hasNone) {
        noneTagNamespaces.push(ns || '__other__');
      }
    });

    return {
      categories,
      colors,
      hasNoColor,
      sizes,
      hasNoSize,
      availableTags: [...availableTagsSet],
      noneTagNamespaces,
      archiveReasons,
      removalReasons,
    };
  }

  async findOne(
    id: number,
    userId?: number,
    viewOwner?: number,
  ): Promise<Garment> {
    const garment = await this.garmentRepository.findOne(id, {
      populate: [
        'photo',
        'outfits',
        'outfits.selfie',
        'outfits.garments',
        'outfits.garments.photo',
        'tags',
        'statusHistory',
      ],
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

    if (dto.tags !== undefined) {
      const tags = await this.resolveOrCreateTags(dto.tags, userId);
      garment.tags.set(tags);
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
      tags?: string | string[];
    },
    userId?: number,
  ): Promise<Garment> {
    const source = await this.garmentRepository.findOne(sourceId, {
      populate: ['photo', 'tags'],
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

    const tagSource =
      dto.tags !== undefined
        ? dto.tags
        : source.tags
            .getItems()
            .map((t) => (t.namespace ? `${t.namespace}:${t.value}` : t.value));
    if (tagSource.length > 0) {
      const tags = await this.resolveOrCreateTags(tagSource, userId);
      garment.tags.set(tags);
    }

    await this.garmentRepository.getEntityManager().persistAndFlush(garment);
    return garment;
  }

  async findAvailableFilters(userId?: number): Promise<{
    brands: string[];
    sizes: string[];
    categories: string[];
    tagGroups: TagGroup[];
  }> {
    const where = userId != null ? { owner: { id: userId } } : { owner: null };
    const garments = await this.garmentRepository.find(where, {
      populate: ['tags'],
    });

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

    const tagGroups = groupTags(garments.flatMap((g) => g.tags.getItems()));

    return { brands, sizes, categories, tagGroups };
  }

  async findAllTagGroups(userId?: number): Promise<TagGroup[]> {
    const where = userId != null ? { owner: { id: userId } } : { owner: null };
    const tags = await this.tagRepository.find(where);
    return groupTags(tags);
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
            dto.crop,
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
    if ('tags' in dto && dto.tags !== undefined) {
      const tags = await this.resolveOrCreateTags(dto.tags, userId);
      garment.tags.set(tags);
    }

    await this.garmentRepository.getEntityManager().flush();
    return garment;
  }

  async removePhoto(
    id: number,
    userId?: number,
    requestingUserId?: number,
  ): Promise<void> {
    const garment = await this.findOne(id, requestingUserId, userId);
    await this.deleteOldPhoto(garment);
    garment.photo = undefined;
    await this.garmentRepository.getEntityManager().flush();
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
      const nobgFullFileName = this.fileService.nobgFullFileName(oldFileName);
      await this.fileService
        .delete(nobgFullFileName)
        .catch((err) => this.logger.warn(err));
    }
  }

  async updateNobg(
    id: number,
    nobgPhoto: MultipartFile | undefined,
    userId?: number,
    requestingUserId?: number,
    crop?: { x: number; y: number; size: number },
  ): Promise<void> {
    const garment = await this.findOne(id, requestingUserId, userId);
    if (!garment.photo?.fileName) return;
    await this.streamNobgIfPresent(nobgPhoto, garment.photo.fileName, crop);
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
    crop?: { x: number; y: number; size: number },
  ): Promise<void> {
    if (!nobgPhoto) return Promise.resolve();
    const fileStream = nobgPhoto.file;
    return this.fileService.storeNobgVariantFromStream(
      fileStream,
      photoFileName,
      crop,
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
    await this.syncAffectedOutfits(garment, eventDate);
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
    await this.syncAffectedOutfits(garment, eventDate);
    await this.garmentRepository.getEntityManager().flush();
    return garment;
  }

  private async syncAffectedOutfits(
    garment: Garment,
    occurredAt: Date,
  ): Promise<void> {
    const outfits = garment.outfits?.getItems?.() ?? [];
    if (outfits.length === 0) return;

    const em = this.garmentRepository.getEntityManager();
    await em.populate(outfits, ['garments']);
    const garmentLabel = garment.name?.trim() || `Garment #${garment.id}`;

    for (const outfit of outfits) {
      const items = outfit.garments.getItems();
      const hasRemoved = items.some((g) => g.removed);
      const hasArchived = items.some((g) => g.archived);

      if (hasRemoved) {
        if (!outfit.removed) {
          outfit.removed = true;
          outfit.removalReason = OutfitRemovalReason.GARMENT_REMOVED;
          outfit.removedAt = occurredAt;
          outfit.archived = false;
          outfit.archiveReason = undefined;
          outfit.archivedAt = undefined;
          em.persist(
            em.create(OutfitStatusHistory, {
              outfit: outfit as any,
              action: OutfitStatusAction.REMOVED,
              reason: OutfitRemovalReason.GARMENT_REMOVED,
              note: garmentLabel,
              occurredAt,
              createdAt: new Date(),
            }),
          );
        }
        continue;
      }

      if (
        outfit.removed &&
        outfit.removalReason === OutfitRemovalReason.GARMENT_REMOVED
      ) {
        outfit.removed = false;
        outfit.removalReason = undefined;
        outfit.removedAt = undefined;
        em.persist(
          em.create(OutfitStatusHistory, {
            outfit: outfit as any,
            action: OutfitStatusAction.RESTORED,
            note: garmentLabel,
            occurredAt,
            createdAt: new Date(),
          }),
        );
      }

      if (!outfit.removed && hasArchived && !outfit.archived) {
        outfit.archived = true;
        outfit.archiveReason = OutfitArchiveReason.GARMENT_ARCHIVED;
        outfit.archivedAt = occurredAt;
        em.persist(
          em.create(OutfitStatusHistory, {
            outfit: outfit as any,
            action: OutfitStatusAction.ARCHIVED,
            reason: OutfitArchiveReason.GARMENT_ARCHIVED,
            note: garmentLabel,
            occurredAt,
            createdAt: new Date(),
          }),
        );
      } else if (
        !outfit.removed &&
        !hasArchived &&
        outfit.archived &&
        outfit.archiveReason === OutfitArchiveReason.GARMENT_ARCHIVED
      ) {
        outfit.archived = false;
        outfit.archiveReason = undefined;
        outfit.archivedAt = undefined;
        em.persist(
          em.create(OutfitStatusHistory, {
            outfit: outfit as any,
            action: OutfitStatusAction.UNARCHIVED,
            note: garmentLabel,
            occurredAt,
            createdAt: new Date(),
          }),
        );
      }
    }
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
      [RemovalReason.REPURPOSED]: 'lang.REMOVAL_REASON_REPURPOSED',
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
