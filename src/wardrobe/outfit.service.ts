import { EntityRepository, FilterQuery, wrap } from '@mikro-orm/core';
import { InjectRepository } from '@mikro-orm/nestjs';
import { MultipartFile } from '@fastify/multipart';
import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';
import { File } from '../dal/entity/file.entity';
import { Garment } from '../dal/entity/garment.entity';
import { Outfit, OutfitSlot } from '../dal/entity/outfit.entity';
import {
  OutfitStatusAction,
  OutfitStatusHistory,
} from '../dal/entity/outfit-status-history.entity';
import { OutfitCalendar } from '../dal/entity/outfit-calendar.entity';
import { User } from '../dal/entity/user.entity';
import { FileService } from '../file/file-service.abstract';
import { GarmentCategory } from './garment-category.enum';
import { GarmentService } from './garment.service';
import { OutfitArchiveReason } from './outfit-archive-reason.enum';
import { OutfitRemovalReason } from './outfit-removal-reason.enum';
import { CreateOutfitDto } from './dto/create-outfit.dto';
import { UpdateOutfitDto } from './dto/update-outfit.dto';
import { sanitizeOutfitSlot } from './outfit-flatlay.util';
export type OutfitSort =
  | 'newest'
  | 'oldest'
  | 'most_worn'
  | 'least_worn'
  | 'last_worn_desc'
  | 'last_worn_asc'
  | 'name_asc'
  | 'name_desc';

export type OutfitWithSortLabel = Outfit & { sortLabel?: string };

import {
  buildTagFilterConditions,
  groupTags,
  parseTagStrings,
  TagGroup,
} from './tag.util';
@Injectable()
export class OutfitService {
  private readonly logger = new Logger(OutfitService.name);

  constructor(
    @InjectRepository(Outfit)
    private readonly outfitRepository: EntityRepository<Outfit>,
    @InjectRepository(Garment)
    private readonly garmentRepository: EntityRepository<Garment>,
    @InjectRepository(User)
    private readonly userRepository: EntityRepository<User>,
    private readonly garmentService: GarmentService,
    private readonly fileService: FileService,
    @Optional()
    @InjectRepository(OutfitCalendar)
    private readonly calendarRepository?: EntityRepository<OutfitCalendar>,
    @Optional()
    @InjectRepository(OutfitStatusHistory)
    private readonly historyRepository?: EntityRepository<OutfitStatusHistory>,
  ) {}

  async findAll(
    userId?: number,
    sort?: OutfitSort,
    dto: {
      tag?: string | string[];
      keyword?: string;
      archived?: string;
      archiveReason?: string;
      removed?: string;
      removalReason?: string;
    } = {},
  ): Promise<OutfitWithSortLabel[]> {
    const parsedTags = parseTagStrings(dto.tag);
    const tagAndConditions = buildTagFilterConditions<Outfit>(parsedTags);
    const trimmedKeyword = dto.keyword?.trim();
    const validArchiveReason = this.parseArchiveReason(dto.archiveReason);
    const validRemovalReason = this.parseRemovalReason(dto.removalReason);
    const excludeRemoved =
      dto.removed !== 'true' && dto.removed !== 'all' && !validRemovalReason;
    const excludeArchived =
      excludeRemoved &&
      dto.archived !== 'true' &&
      dto.archived !== 'all' &&
      !validArchiveReason;
    const where: FilterQuery<Outfit> = {
      ...(userId != null ? { owner: { id: userId } } : { owner: null }),
      ...(excludeRemoved ? { removed: false } : {}),
      ...(excludeArchived ? { archived: false } : {}),
      ...(tagAndConditions.length > 0 ? { $and: tagAndConditions } : {}),
      ...(trimmedKeyword
        ? {
            $or: [
              { name: { $like: `%${trimmedKeyword}%` } },
              { notes: { $like: `%${trimmedKeyword}%` } },
              { garments: { name: { $like: `%${trimmedKeyword}%` } } },
              { tags: { value: { $like: `%${trimmedKeyword}%` } } },
            ],
          }
        : {}),
    };
    const orderBy = this.resolveOrderBy(sort);
    const allOutfits: OutfitWithSortLabel[] = await this.outfitRepository.find(
      where,
      { populate: ['garments', 'garments.photo', 'selfie', 'tags'], orderBy },
    );
    const outfits = allOutfits.filter((outfit) => {
      const status = this.getEffectiveStatus(outfit);
      if (validRemovalReason) {
        return status.removed && status.removalReason === validRemovalReason;
      }
      if (validArchiveReason) {
        const matchesRemoved =
          dto.removed === 'true'
            ? status.removed
            : dto.removed === 'all'
              ? true
              : !status.removed;
        return (
          status.archived &&
          status.archiveReason === validArchiveReason &&
          matchesRemoved
        );
      }
      const matchesArchived =
        dto.archived === 'true'
          ? status.archived
          : dto.archived === 'all'
            ? true
            : !status.archived;
      const matchesRemoved =
        dto.removed === 'true'
          ? status.removed
          : dto.removed === 'all'
            ? true
            : !status.removed;
      return matchesArchived && matchesRemoved;
    });

    if (
      sort === 'most_worn' ||
      sort === 'least_worn' ||
      sort === 'last_worn_desc' ||
      sort === 'last_worn_asc'
    ) {
      const wearStats = await this.getOutfitWearStats(userId);
      const isCount = sort === 'most_worn' || sort === 'least_worn';
      const dir = sort === 'most_worn' || sort === 'last_worn_desc' ? -1 : 1;
      outfits.sort((a, b) => {
        const aStat = wearStats.get(a.id);
        const bStat = wearStats.get(b.id);
        const aVal = isCount ? (aStat?.count ?? 0) : (aStat?.lastWornMs ?? 0);
        const bVal = isCount ? (bStat?.count ?? 0) : (bStat?.lastWornMs ?? 0);
        const diff = aVal - bVal;
        return diff !== 0 ? diff * dir : b.id - a.id;
      });
      for (const outfit of outfits) {
        const stat = wearStats.get(outfit.id);
        outfit.sortLabel = isCount
          ? this.formatWearCount(stat?.count ?? 0)
          : this.formatLastWorn(stat?.lastWornMs);
      }
    }

    return outfits;
  }

  async findAvailableTagGroups(userId?: number): Promise<TagGroup[]> {
    const where = userId != null ? { owner: { id: userId } } : { owner: null };
    const outfits = await this.outfitRepository.find(where, {
      populate: ['tags'],
      fields: ['id', 'tags'],
    });
    return groupTags(outfits.flatMap((o) => o.tags.getItems()));
  }

  private resolveOrderBy(sort?: string): Record<string, 'ASC' | 'DESC'> {
    switch (sort) {
      case 'oldest':
        return { id: 'ASC' };
      case 'name_asc':
        return { name: 'ASC', id: 'DESC' };
      case 'name_desc':
        return { name: 'DESC', id: 'DESC' };
      case 'newest':
      default:
        return { id: 'DESC' };
    }
  }

  private async getOutfitWearStats(
    ownerId?: number,
  ): Promise<Map<number, { count: number; lastWornMs: number }>> {
    const stats = new Map<number, { count: number; lastWornMs: number }>();
    if (!this.calendarRepository) return stats;
    const ownerFilter =
      ownerId != null ? { owner: { id: ownerId } } : { owner: null };
    const entries = await this.calendarRepository.find({
      ...ownerFilter,
      wornAt: { $ne: null },
    });
    for (const entry of entries) {
      const outfitId = entry.outfit?.id;
      if (outfitId == null || !entry.wornAt) continue;
      const wornMs = entry.wornAt.getTime();
      const prev = stats.get(outfitId);
      if (prev) {
        prev.count += 1;
        if (wornMs > prev.lastWornMs) prev.lastWornMs = wornMs;
      } else {
        stats.set(outfitId, { count: 1, lastWornMs: wornMs });
      }
    }
    return stats;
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

  async findOne(id: number, userId?: number): Promise<Outfit> {
    const outfit = await this.outfitRepository.findOne(id, {
      populate: [
        'garments',
        'garments.photo',
        'selfie',
        'tags',
        'statusHistory',
      ],
    });
    if (!outfit) throw new NotFoundException('Outfit not found');
    if (userId != null) {
      // auth mode: must be the owner
      if (outfit.owner?.id !== userId) throw new ForbiddenException();
    } else {
      // no-auth mode: only allow ownerless outfits
      if (outfit.owner != null) throw new ForbiddenException();
    }
    return outfit;
  }

  async findOneByShareableId(shareableId: string): Promise<Outfit> {
    const outfit = await this.outfitRepository.findOne(
      { shareableId },
      { populate: ['garments', 'garments.photo', 'selfie', 'tags'] },
    );
    if (!outfit) throw new NotFoundException('Outfit not found');
    return outfit;
  }

  async create(dto: CreateOutfitDto, userId?: number): Promise<Outfit> {
    const outfit = this.outfitRepository.create({
      name: dto.name,
      notes: dto.notes,
      slots: dto.slots,
    });

    const garmentIds =
      dto.slots
        ?.map((s) => s.garmentId)
        .filter((id): id is number => id !== null) ?? [];

    if (garmentIds.length) {
      const garments = await this.garmentRepository.find({
        id: { $in: garmentIds },
      });
      outfit.garments.set(garments);
    }

    if (userId != null) {
      const user = await this.userRepository.findOneOrFail(userId);
      outfit.owner = user as any;
    }

    if (dto.tags !== undefined) {
      const tags = await this.garmentService.resolveOrCreateTags(
        dto.tags,
        userId,
      );
      outfit.tags.set(tags);
    }

    await this.outfitRepository.getEntityManager().persistAndFlush(outfit);
    return outfit;
  }

  async update(
    id: number,
    dto: UpdateOutfitDto,
    userId?: number,
  ): Promise<Outfit> {
    const outfit = await this.findOne(id, userId);

    wrap(outfit).assign({
      name: dto.name ?? outfit.name,
      notes: dto.notes ?? outfit.notes,
      slots: dto.slots ?? outfit.slots,
    });

    if (dto.slots !== undefined) {
      const garmentIds = dto.slots
        .map((s) => s.garmentId)
        .filter((id): id is number => id !== null);
      const garments = await this.garmentRepository.find({
        id: { $in: garmentIds },
      });
      outfit.garments.set(garments);
    }

    if (dto.tags !== undefined) {
      const tags = await this.garmentService.resolveOrCreateTags(
        dto.tags,
        userId,
      );
      outfit.tags.set(tags);
    }

    await this.outfitRepository.getEntityManager().flush();
    return outfit;
  }

  async updateSelfie(
    id: number,
    files: AsyncIterableIterator<MultipartFile>,
    userId?: number,
    crop?: { x: number; y: number; size: number },
  ): Promise<Outfit> {
    let photoPromise: Promise<File> | undefined;
    let nobgPromise: Promise<void> | undefined;
    const selfieFileName = `${randomUUID()}.webp`;

    for await (const file of files) {
      if (file.fieldname === 'photo') {
        photoPromise = this.fileService.storeImageFromFileUpload(
          file,
          userId,
          selfieFileName,
        );
      } else if (file.fieldname === 'nobgPhoto') {
        nobgPromise = this.fileService.storeNobgVariantFromStream(
          file.file,
          selfieFileName,
          crop,
        );
      } else {
        file.file.resume();
      }
    }

    let selfie: File | undefined;
    if (photoPromise) {
      [selfie] = await Promise.all([
        photoPromise,
        nobgPromise ?? Promise.resolve(),
      ]);
    }

    const outfit = await this.findOne(id, userId);
    if (selfie) {
      await this.deleteOldSelfie(outfit);
      outfit.selfie = selfie as any;
      await this.outfitRepository.getEntityManager().flush();
    }
    return outfit;
  }

  async updateSelfieNobg(
    id: number,
    nobgPhoto: MultipartFile | undefined,
    userId?: number,
    crop?: { x: number; y: number; size: number },
  ): Promise<void> {
    const outfit = await this.findOne(id, userId);
    if (!outfit.selfie?.fileName || !nobgPhoto) return;
    await this.fileService.storeNobgVariantFromStream(
      nobgPhoto.file,
      outfit.selfie.fileName,
      crop,
    );
  }

  async removeSelfie(id: number, userId?: number): Promise<void> {
    const outfit = await this.findOne(id, userId);
    await this.deleteOldSelfie(outfit);
    outfit.selfie = undefined;
    await this.outfitRepository.getEntityManager().flush();
  }

  private async deleteOldSelfie(outfit: Outfit): Promise<void> {
    const oldFileName = outfit.selfie?.fileName;
    if (!oldFileName) return;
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

  getEffectiveStatus(outfit: Outfit): {
    archived: boolean;
    archiveReason?: OutfitArchiveReason;
    removed: boolean;
    removalReason?: OutfitRemovalReason;
  } {
    const garments = outfit.garments?.getItems?.() ?? [];
    const hasRemovedGarment = garments.some((g) => g.removed);
    const hasArchivedGarment = garments.some((g) => g.archived);
    const isExplicitlyRemoved =
      outfit.removed &&
      outfit.removalReason !== OutfitRemovalReason.GARMENT_REMOVED;
    const isExplicitlyArchived =
      outfit.archived &&
      outfit.archiveReason !== OutfitArchiveReason.GARMENT_ARCHIVED;

    if (isExplicitlyRemoved || hasRemovedGarment) {
      return {
        archived: false,
        archiveReason: undefined,
        removed: true,
        removalReason: isExplicitlyRemoved
          ? outfit.removalReason
          : OutfitRemovalReason.GARMENT_REMOVED,
      };
    }

    if (isExplicitlyArchived || hasArchivedGarment) {
      return {
        archived: true,
        archiveReason: isExplicitlyArchived
          ? outfit.archiveReason
          : OutfitArchiveReason.GARMENT_ARCHIVED,
        removed: false,
        removalReason: undefined,
      };
    }

    return {
      archived: false,
      archiveReason: undefined,
      removed: false,
      removalReason: undefined,
    };
  }

  async isWorn(id: number, userId?: number): Promise<boolean> {
    if (!this.calendarRepository) return false;
    const ownerFilter =
      userId != null ? { owner: { id: userId } } : { owner: null };
    const count = await this.calendarRepository.count({
      ...ownerFilter,
      outfit: { id },
      wornAt: { $ne: null },
    });
    return count > 0;
  }

  async remove(id: number, userId?: number): Promise<void> {
    const outfit = await this.findOne(id, userId);
    if (await this.isWorn(id, userId)) {
      throw new ConflictException(
        'Outfit has been worn and must be removed instead of deleted',
      );
    }
    await this.deleteOldSelfie(outfit);
    await this.outfitRepository.getEntityManager().removeAndFlush(outfit);
  }

  async archive(
    id: number,
    userId?: number,
    reason?: OutfitArchiveReason,
    occurredAt?: Date,
    note?: string,
  ): Promise<Outfit> {
    const outfit = await this.findOne(id, userId);
    if (outfit.removed) {
      throw new BadRequestException(
        'Cannot archive a removed outfit; restore it first',
      );
    }
    const eventDate = occurredAt ?? new Date();
    const cleanNote = note?.trim() || undefined;
    if (outfit.archived) {
      outfit.archived = false;
      outfit.archiveReason = undefined;
      outfit.archivedAt = undefined;
      this.recordHistory(
        outfit,
        OutfitStatusAction.UNARCHIVED,
        undefined,
        cleanNote,
        eventDate,
      );
    } else {
      outfit.archived = true;
      outfit.archiveReason = reason;
      outfit.archivedAt = eventDate;
      this.recordHistory(
        outfit,
        OutfitStatusAction.ARCHIVED,
        reason,
        cleanNote,
        eventDate,
      );
    }
    await this.outfitRepository.getEntityManager().flush();
    return outfit;
  }

  async removeFromOutfits(
    id: number,
    userId?: number,
    reason?: OutfitRemovalReason,
    occurredAt?: Date,
    note?: string,
  ): Promise<Outfit> {
    const outfit = await this.findOne(id, userId);
    const eventDate = occurredAt ?? new Date();
    const cleanNote = note?.trim() || undefined;
    if (outfit.removed) {
      outfit.removed = false;
      outfit.removalReason = undefined;
      outfit.removedAt = undefined;
      this.recordHistory(
        outfit,
        OutfitStatusAction.RESTORED,
        undefined,
        cleanNote,
        eventDate,
      );
    } else {
      outfit.removed = true;
      outfit.removalReason = reason;
      outfit.removedAt = eventDate;
      outfit.archived = false;
      outfit.archiveReason = undefined;
      outfit.archivedAt = undefined;
      this.recordHistory(
        outfit,
        OutfitStatusAction.REMOVED,
        reason,
        cleanNote,
        eventDate,
      );
    }
    await this.outfitRepository.getEntityManager().flush();
    return outfit;
  }

  private recordHistory(
    outfit: Outfit,
    action: OutfitStatusAction,
    reason: string | undefined,
    note: string | undefined,
    occurredAt: Date,
  ): void {
    const em = this.outfitRepository.getEntityManager();
    const entry = this.historyRepository
      ? this.historyRepository.create({
          outfit: outfit as any,
          action,
          reason,
          note,
          occurredAt,
          createdAt: new Date(),
        })
      : em.create(OutfitStatusHistory, {
          outfit: outfit as any,
          action,
          reason,
          note,
          occurredAt,
          createdAt: new Date(),
        });
    em.persist(entry);
  }

  parseArchiveReason(input?: string): OutfitArchiveReason | undefined {
    if (!input) return undefined;
    const valid = Object.values(OutfitArchiveReason) as string[];
    return valid.includes(input) ? (input as OutfitArchiveReason) : undefined;
  }

  parseRemovalReason(input?: string): OutfitRemovalReason | undefined {
    if (!input) return undefined;
    const valid = Object.values(OutfitRemovalReason) as string[];
    return valid.includes(input) ? (input as OutfitRemovalReason) : undefined;
  }

  resolveArchiveReasonLabel(
    reason: OutfitArchiveReason | string | undefined,
    i18n: I18nContext,
  ): string | undefined {
    if (!reason) return undefined;
    const keyMap: Record<OutfitArchiveReason, string> = {
      [OutfitArchiveReason.SEASONAL]: 'lang.OUTFIT_ARCHIVE_REASON_SEASONAL',
      [OutfitArchiveReason.NOT_IN_ROTATION]:
        'lang.OUTFIT_ARCHIVE_REASON_NOT_IN_ROTATION',
      [OutfitArchiveReason.GARMENT_ARCHIVED]:
        'lang.OUTFIT_ARCHIVE_REASON_GARMENT_ARCHIVED',
      [OutfitArchiveReason.OTHER]: 'lang.ARCHIVE_REASON_OTHER',
    };
    const key = keyMap[reason as OutfitArchiveReason];
    return key ? i18n.t(key) : reason;
  }

  resolveRemovalReasonLabel(
    reason: OutfitRemovalReason | string | undefined,
    i18n: I18nContext,
  ): string | undefined {
    if (!reason) return undefined;
    const keyMap: Record<OutfitRemovalReason, string> = {
      [OutfitRemovalReason.RETIRED]: 'lang.OUTFIT_REMOVAL_REASON_RETIRED',
      [OutfitRemovalReason.GARMENT_REMOVED]:
        'lang.OUTFIT_REMOVAL_REASON_GARMENT_REMOVED',
      [OutfitRemovalReason.OTHER]: 'lang.REMOVAL_REASON_OTHER',
    };
    const key = keyMap[reason as OutfitRemovalReason];
    return key ? i18n.t(key) : reason;
  }

  resolveHistoryReasonLabel(
    action: OutfitStatusAction | string,
    reason: string | undefined,
    i18n: I18nContext,
  ): string | undefined {
    if (!reason) return undefined;
    if (action === OutfitStatusAction.REMOVED) {
      return this.resolveRemovalReasonLabel(reason, i18n);
    }
    if (action === OutfitStatusAction.ARCHIVED) {
      return this.resolveArchiveReasonLabel(reason, i18n);
    }
    return reason;
  }

  parseSlotsFromBody(
    category: string | string[] | undefined,
    garmentId: string | string[] | undefined,
    slotsJson?: string,
  ): OutfitSlot[] {
    if (typeof slotsJson === 'string' && slotsJson.trim()) {
      try {
        const parsed = JSON.parse(slotsJson);
        if (Array.isArray(parsed)) {
          return parsed
            .map((item) => sanitizeOutfitSlot(item))
            .filter(
              (slot): slot is OutfitSlot =>
                slot !== null && slot.garmentId !== null,
            );
        }
      } catch {
        // Fall through to legacy category/garmentId arrays
      }
    }
    const cats = Array.isArray(category)
      ? category
      : category
        ? [category]
        : [];
    const ids = Array.isArray(garmentId)
      ? garmentId
      : garmentId
        ? [garmentId]
        : [];
    return cats.map((cat, i) => ({
      category: cat,
      garmentId: ids[i] ? Number(ids[i]) : null,
    }));
  }

  buildCategoryRows(
    garments: Garment[],
    selectedIds: number[],
    i18n: I18nContext,
    slots?: OutfitSlot[],
  ) {
    const grouped: Partial<Record<string, Garment[]>> = {};
    for (const g of garments) {
      (grouped[g.category] ??= []).push(g);
    }

    const toRow = (
      category: string,
      items: Garment[],
      selectedId: number | null,
      defaultFirst = false,
    ) => {
      const selectedIdx =
        selectedId != null ? items.findIndex((g) => g.id === selectedId) : -1;
      let idx = 0;
      if (selectedIdx >= 0) {
        idx = selectedIdx + 1;
      } else if (defaultFirst && items.length > 0) {
        idx = 1;
      }
      return this.buildRow(category, items, idx, i18n);
    };

    // Slot-based path: preserves saved order and duplicate categories
    if (slots?.length) {
      return slots
        .filter((slot) => grouped[slot.category]?.length)
        .map((slot) => {
          const items = grouped[slot.category]!;
          const selected =
            slot.garmentId != null
              ? (items.find((g) => g.id === slot.garmentId) ?? null)
              : null;
          return toRow(slot.category, items, selected?.id ?? null, false);
        });
    }

    // Fallback: enum order, one row per category with garments
    const enumOrder = Object.values(GarmentCategory);
    const orderedKeys = [
      ...enumOrder.filter((c) => grouped[c]?.length),
      ...Object.keys(grouped)
        .filter(
          (c) => !(enumOrder as string[]).includes(c) && grouped[c]?.length,
        )
        .sort(),
    ];
    return orderedKeys.map((cat) => {
      const items = grouped[cat]!;
      const selected = items.find((g) => selectedIds.includes(g.id)) ?? null;
      return toRow(cat, items, selected?.id ?? null, true);
    });
  }

  buildRow(category: string, items: Garment[], idx: number, i18n: I18nContext) {
    const count = items.length;
    const sel = idx > 0 ? (items[idx - 1] ?? null) : null;
    return {
      value: category,
      label: this.garmentService.resolveCategoryLabel(category, i18n),
      garmentCount: count,
      currentIndex: idx,
      prevIndex: idx === 0 ? count : idx - 1,
      nextIndex: idx === count ? 0 : idx + 1,
      currentGarment: sel
        ? {
            id: sel.id,
            name: sel.name,
            photo: sel.photo ? `/file/nobg/${sel.photo.fileName}` : null,
            brand: sel.brand ?? null,
            color: sel.color ?? null,
            size: sel.size ?? null,
            notes: sel.notes ?? null,
          }
        : null,
      garmentId: sel?.id ?? null,
    };
  }
}
