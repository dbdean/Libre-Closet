import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Render,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { I18n, I18nContext } from 'nestjs-i18n';
import { ConditionalAuthGuard } from '../auth/conditional-auth.guard';
import { Payload } from '../auth/dto/payload.dto';
import { OutfitService, type OutfitSort } from './outfit.service';
import { GarmentService } from './garment.service';
import { CalendarService } from './calendar.service';
import { parseSquareCropParam } from '../file/file-service.abstract';
import { orderOutfitGarments } from './outfit-order.util';
import {
  buildFlatLayItems,
  getDefaultFlatLayTransform,
} from './outfit-flatlay.util';
import { GarmentColor } from './garment-color.enum';
import { ArchiveReason } from './archive-reason.enum';
import { OutfitArchiveReason } from './outfit-archive-reason.enum';
import { OutfitRemovalReason } from './outfit-removal-reason.enum';
import { OutfitStatusAction } from '../dal/entity/outfit-status-history.entity';
import type { SearchGarmentDto } from './dto/search-garment.dto';
import {
  buildActiveTagChips,
  formatTagsForView,
  parseTagStrings,
} from './tag.util';
import {
  OUTFITS_PREFS_COOKIE,
  buildOutfitsPrefsRedirectUrl,
} from './outfits-prefs.util';

@UseGuards(ConditionalAuthGuard)
@Controller('outfits')
export class OutfitController {
  private readonly logger = new Logger(OutfitController.name);

  constructor(
    private readonly outfitService: OutfitService,
    private readonly garmentService: GarmentService,
    private readonly calendarService: CalendarService,
  ) {}

  private userId(req: FastifyRequest): number | undefined {
    return (req['user'] as Payload | undefined)?.userId;
  }

  private async buildPickerFilterContext(
    userId: number | undefined,
    i18n: I18nContext,
  ) {
    const [filters, initialAvailableFilters] = await Promise.all([
      this.garmentService.findAvailableFilters(userId),
      this.garmentService.findAvailableFiltersForQuery(userId, {}),
    ]);
    return {
      availableCategories: filters.categories.map((value) => ({
        value,
        label: this.garmentService.resolveCategoryLabel(value, i18n),
      })),
      colors: (Object.values(GarmentColor) as string[]).map((value) => ({
        value,
        label: this.garmentService.resolveColorLabel(value, i18n),
      })),
      availableSizes: filters.sizes,
      pickerTagGroups: filters.tagGroups,
      archiveReasons: Object.values(ArchiveReason).map((value) => ({
        value,
        label:
          this.garmentService.resolveArchiveReasonLabel(value, i18n) ?? value,
      })),
      initialAvailableFilters,
      pickerSearch: { sort: 'acquired_desc' },
    };
  }

  @Get()
  async index(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @I18n() i18n: I18nContext,
    @Query('sort') sort?: OutfitSort,
    @Query()
    query: {
      sort?: string;
      tag?: string | string[];
      keyword?: string;
      archived?: string;
      archiveReason?: string;
      removed?: string;
      removalReason?: string;
    } = {},
  ) {
    const cookies = req.cookies as Record<string, string> | undefined;
    const redirectUrl = buildOutfitsPrefsRedirectUrl(
      query,
      cookies?.[OUTFITS_PREFS_COOKIE],
    );
    if (redirectUrl) {
      return reply.redirect(redirectUrl, 302);
    }

    const userId = this.userId(req);
    const parsedTags = parseTagStrings(query.tag);
    const { activeTags, activeTagKeys } = buildActiveTagChips(
      parsedTags,
      '/outfits',
    );
    const [outfitList, tagGroups] = await Promise.all([
      this.outfitService.findAll(userId, sort, {
        tag: query.tag,
        keyword: query.keyword,
        archived: query.archived,
        archiveReason: query.archiveReason,
        removed: query.removed,
        removalReason: query.removalReason,
      }),
      this.outfitService.findAvailableTagGroups(userId),
    ]);
    const wornDatesMap = await this.calendarService.getWornDatesByOutfitIds(
      outfitList.map((o) => o.id),
      userId,
    );
    const outfits = outfitList.map((outfit) => {
      const allWornDays = wornDatesMap.get(outfit.id) ?? [];
      const wornDays = allWornDays.slice(0, 3);
      const flatLay = buildFlatLayItems(outfit);
      const status = this.outfitService.getEffectiveStatus(outfit);
      return {
        id: outfit.id,
        name: outfit.name,
        notes: outfit.notes,
        selfie: outfit.selfie,
        sortLabel: outfit.sortLabel,
        archived: status.archived,
        archiveReason: status.archiveReason ?? null,
        archiveReasonLabel: status.archiveReason
          ? this.outfitService.resolveArchiveReasonLabel(
              status.archiveReason,
              i18n,
            )
          : null,
        removed: status.removed,
        removalReason: status.removalReason ?? null,
        removalReasonLabel: status.removalReason
          ? this.outfitService.resolveRemovalReasonLabel(
              status.removalReason,
              i18n,
            )
          : null,
        garments: flatLay.hasFlatLay ? [] : orderOutfitGarments(outfit),
        hasFlatLay: flatLay.hasFlatLay,
        flatLayItems: flatLay.items,
        tags: outfit.tags.getItems(),
        wornDays,
        extraWornDaysCount: Math.max(0, allWornDays.length - wornDays.length),
      };
    });
    const viewData = {
      outfits,
      sort: sort || 'newest',
      keyword: query.keyword?.trim() || '',
      tagGroups,
      activeTags,
      activeTagKeys,
      outfitArchiveReasons: this.buildOutfitArchiveReasons(i18n),
      outfitRemovalReasons: this.buildOutfitRemovalReasons(i18n),
      activeArchiveReasonLabel: query.archiveReason
        ? this.outfitService.resolveArchiveReasonLabel(
            query.archiveReason,
            i18n,
          )
        : null,
      activeRemovalReasonLabel: query.removalReason
        ? this.outfitService.resolveRemovalReasonLabel(
            query.removalReason,
            i18n,
          )
        : null,
      search: query,
    };
    return reply.view('outfits/index', viewData);
  }

  @Get('new')
  @Render('outfits/form')
  async newForm(
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('scheduleDate') scheduleDate?: string,
    @Query('returnTo') returnTo?: string,
    @Query('garmentId') garmentId?: string,
  ) {
    const userId = this.userId(req);
    const [garments, tagGroups, pickerContext] = await Promise.all([
      this.garmentService.findAll(userId),
      this.garmentService.findAllTagGroups(userId),
      this.buildPickerFilterContext(userId, i18n),
    ]);
    const parsedGarmentId = garmentId ? Number(garmentId) : NaN;
    const preselectedGarment = Number.isInteger(parsedGarmentId)
      ? garments.find((g) => g.id === parsedGarmentId)
      : undefined;
    const categoryRows = preselectedGarment
      ? (() => {
          const items = garments.filter(
            (g) => g.category === preselectedGarment.category,
          );
          const idx = items.findIndex((g) => g.id === preselectedGarment.id) + 1;
          return [
            this.outfitService.buildRow(
              preselectedGarment.category,
              items,
              idx,
              i18n,
            ),
          ];
        })()
      : [];
    const allCategoryRows = this.outfitService.buildCategoryRows(
      garments,
      [],
      i18n,
    );
    const initialFlatLayItems = preselectedGarment
      ? [
          {
            garmentId: preselectedGarment.id,
            category: preselectedGarment.category,
            name: preselectedGarment.name || `Garment #${preselectedGarment.id}`,
            photo: preselectedGarment.photo
              ? `/file/nobg/${preselectedGarment.photo.fileName}`
              : null,
            ...getDefaultFlatLayTransform(preselectedGarment.category, 0),
          },
        ]
      : [];
    return {
      outfit: null,
      scheduleDate: scheduleDate || null,
      returnTo: returnTo || '/outfits',
      hasGarments: garments.length > 0,
      categoryRows,
      allCategoryRows,
      initialFlatLayJson: JSON.stringify(initialFlatLayItems),
      tagGroups,
      outfitTags: [],
      ...pickerContext,
    };
  }

  @Post()
  async create(
    @Body()
    body: {
      name?: string;
      notes?: string;
      scheduleDate?: string;
      category?: string | string[];
      garmentId?: string | string[];
      slotsJson?: string;
      tags?: string | string[];
      returnTo?: string;
      returnToWeek?: string;
    },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const slots = this.outfitService.parseSlotsFromBody(
      body.category,
      body.garmentId,
      body.slotsJson,
    );

    const outfit = await this.outfitService.create(
      { name: body.name, notes: body.notes, slots, tags: body.tags },
      this.userId(req),
    );
    if (body.scheduleDate) {
      await this.calendarService.create(
        { date: new Date(body.scheduleDate), outfitId: outfit.id },
        this.userId(req),
      );
    }
    if (body.returnTo === '/calendar') {
      const week = body.returnToWeek ?? body.scheduleDate;
      return reply.redirect(week ? `/calendar?week=${week}` : '/calendar', 302);
    }
    return reply.redirect(`/outfits/${outfit.id}`, 302);
  }

  @Get('row-fragment')
  async rowFragment(
    @Query('category') category: string,
    @Query('index') indexStr: string,
    @Query('garmentId') garmentIdStr: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @I18n() i18n: I18nContext,
  ) {
    if (!category?.trim()) return reply.status(400).send();
    const parsedGarmentId = garmentIdStr ? Number(garmentIdStr) : NaN;
    const garments = await this.garmentService.findAll(
      this.userId(req),
      Number.isInteger(parsedGarmentId) ? { archived: 'all' } : {},
    );
    const items = garments.filter(
      (g) => g.category === category && (!g.archived || g.id === parsedGarmentId),
    );
    const count = items.length;
    let idx: number;
    if (Number.isInteger(parsedGarmentId)) {
      const foundIdx = items.findIndex((g) => g.id === parsedGarmentId);
      idx = foundIdx >= 0 ? foundIdx + 1 : 1;
    } else {
      const rawIdx =
        indexStr !== undefined && indexStr !== '' ? parseInt(indexStr) : 1;
      idx = Math.min(Math.max(isNaN(rawIdx) ? 1 : rawIdx, 0), count);
    }
    const row = this.outfitService.buildRow(category, items, idx, i18n);
    return reply.viewPartial('partials/outfit_row', { row });
  }

  @Get('garment-picker')
  async garmentPicker(
    @Query() query: SearchGarmentDto,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @I18n() i18n: I18nContext,
  ) {
    const garments = await this.garmentService.findAll(this.userId(req), {
      ...query,
      keyword: query.keyword?.trim() || undefined,
    });
    const items = garments.map((g) => ({
      id: g.id,
      name: g.name,
      category: g.category,
      categoryLabel: this.garmentService.resolveCategoryLabel(g.category, i18n),
      brand: g.brand || null,
      sortLabel: (g as { sortLabel?: string }).sortLabel ?? null,
      archived: Boolean(g.archived),
      archiveReasonLabel: g.archiveReason
        ? this.garmentService.resolveArchiveReasonLabel(g.archiveReason, i18n)
        : null,
      colorLabel: g.color
        ? this.garmentService.resolveColorLabels(g.color, i18n)
        : null,
      photo: g.photo ? `/file/nobg/${g.photo.fileName}` : null,
    }));
    return reply.viewPartial('partials/outfit_garment_picker', {
      garments: items,
    });
  }

  @Get('wardrobe-index')
  async wardrobeIndex(@Req() req: FastifyRequest) {
    const garments = await this.garmentService.findAll(this.userId(req), {
      archived: 'all',
    });
    return {
      items: garments
        .filter((g) => g.photo?.fileName)
        .map((g) => ({
          id: g.id,
          name: g.name || g.brand || `Garment #${g.id}`,
          brand: g.brand || null,
          category: g.category || 'other',
          color: g.color || null,
          archived: Boolean(g.archived),
          archiveReason: g.archiveReason || null,
          fileName: g.photo!.fileName,
        })),
    };
  }

  @Get(':id')
  @Render('outfits/show')
  async show(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
  ) {
    const userId = this.userId(req);
    const outfit = await this.outfitService.findOne(id, userId);
    const calendarEntries = await this.calendarService.getEntriesForOutfit(
      id,
      userId,
    );
    const wornDaysCount = calendarEntries.filter((e) => e.isWorn).length;
    const garments = orderOutfitGarments(outfit);
    const flatLay = buildFlatLayItems(outfit);
    const outfitTags = formatTagsForView(outfit.tags.getItems(), '/outfits');
    const statusHistory = [...outfit.statusHistory.getItems()]
      .sort((a, b) => {
        const diff = b.occurredAt.getTime() - a.occurredAt.getTime();
        return diff !== 0 ? diff : b.id - a.id;
      })
      .map((entry) => ({
        id: entry.id,
        action: entry.action,
        actionLabel: this.resolveHistoryActionLabel(entry.action, i18n),
        reasonLabel: this.outfitService.resolveHistoryReasonLabel(
          entry.action,
          entry.reason,
          i18n,
        ),
        note: entry.note ?? null,
        occurredAtLabel: entry.occurredAt.toLocaleDateString(
          i18n.lang || 'en-GB',
          {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          },
        ),
      }));

    const status = this.outfitService.getEffectiveStatus(outfit);
    const effectiveOutfit = {
      ...outfit,
      id: outfit.id,
      name: outfit.name,
      notes: outfit.notes,
      shareableId: outfit.shareableId,
      selfie: outfit.selfie,
      archived: status.archived,
      archiveReason: status.archiveReason,
      removed: status.removed,
      removalReason: status.removalReason,
    };

    return {
      outfit: effectiveOutfit,
      garments,
      hasFlatLay: flatLay.hasFlatLay,
      flatLayItems: flatLay.items,
      calendarEntries,
      wornDaysCount,
      canHardDelete: wornDaysCount === 0,
      outfitTags,
      archiveReasonLabel: this.outfitService.resolveArchiveReasonLabel(
        status.archiveReason,
        i18n,
      ),
      archivedAtLabel: outfit.archivedAt
        ? outfit.archivedAt.toLocaleDateString(i18n.lang || 'en-GB', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })
        : null,
      removalReasonLabel: this.outfitService.resolveRemovalReasonLabel(
        status.removalReason,
        i18n,
      ),
      removedAtLabel: outfit.removedAt
        ? outfit.removedAt.toLocaleDateString(i18n.lang || 'en-GB', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })
        : null,
      outfitArchiveReasons: this.buildOutfitArchiveReasons(i18n, false),
      outfitRemovalReasons: this.buildOutfitRemovalReasons(i18n, false),
      statusHistory,
      todayDate: new Date().toISOString().slice(0, 10),
    };
  }

  @Get(':id/edit')
  @Render('outfits/form')
  async editForm(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('returnTo') returnTo?: string,
    @Query('returnToWeek') returnToWeek?: string,
  ) {
    const userId = this.userId(req);
    const [outfit, allGarments, tagGroups, pickerContext] = await Promise.all([
      this.outfitService.findOne(id, userId),
      this.garmentService.findAll(userId, {
        archived: 'all',
        removed: 'all',
      }),
      this.garmentService.findAllTagGroups(userId),
      this.buildPickerFilterContext(userId, i18n),
    ]);
    const selectedGarmentIds = outfit.garments.getItems().map((g) => g.id);
    const selectedSet = new Set(selectedGarmentIds);
    const garments = allGarments.filter(
      (g) => (!g.archived && !g.removed) || selectedSet.has(g.id),
    );
    const outfitTags = formatTagsForView(outfit.tags.getItems(), '/outfits');
    const flatLay = buildFlatLayItems(outfit);
    const initialFlatLayItems = flatLay.items.map((item) => ({
      garmentId: item.garment.id,
      category: item.category,
      name: item.garment.name || `Garment #${item.garment.id}`,
      archived: Boolean(item.garment.archived),
      archiveReason: item.garment.archiveReason ?? null,
      removed: Boolean(item.garment.removed),
      removalReason: item.garment.removalReason ?? null,
      photo: item.garment.photo
        ? `/file/nobg/${item.garment.photo.fileName}`
        : null,
      position: item.position,
      rotation: item.rotation,
      scale: item.scale,
      zIndex: item.zIndex,
    }));
    return {
      outfit,
      returnTo: returnTo || `/outfits/${id}`,
      returnToWeek: returnToWeek || null,
      hasGarments: garments.length > 0,
      categoryRows: this.outfitService.buildCategoryRows(
        garments,
        selectedGarmentIds,
        i18n,
        outfit.slots,
      ),
      allCategoryRows: this.outfitService.buildCategoryRows(garments, [], i18n),
      initialFlatLayJson: JSON.stringify(initialFlatLayItems),
      tagGroups,
      outfitTags,
      ...pickerContext,
    };
  }

  @Post(':id')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      name?: string;
      notes?: string;
      scheduleDate?: string;
      category?: string | string[];
      garmentId?: string | string[];
      slotsJson?: string;
      tags?: string | string[];
      returnTo?: string;
      returnToWeek?: string;
    },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const slots = this.outfitService.parseSlotsFromBody(
      body.category,
      body.garmentId,
      body.slotsJson,
    );

    await this.outfitService.update(
      id,
      { name: body.name, notes: body.notes, slots, tags: body.tags ?? [] },
      this.userId(req),
    );
    if (body.scheduleDate) {
      await this.calendarService.create(
        { date: new Date(body.scheduleDate), outfitId: id },
        this.userId(req),
      );
    }
    if (body.returnTo === '/calendar') {
      const week = body.returnToWeek ?? body.scheduleDate;
      return reply.redirect(week ? `/calendar?week=${week}` : '/calendar', 302);
    }
    return reply.redirect(`/outfits/${id}`, 302);
  }

  @Post(':id/add-garments')
  async addGarments(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      category?: string | string[];
      garmentId?: string | string[];
    },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const userId = this.userId(req);
    const outfit = await this.outfitService.findOne(id, userId);
    const existingSlots =
      outfit.slots && outfit.slots.length > 0
        ? [...outfit.slots]
        : outfit.garments
            .getItems()
            .map((g) => ({ category: g.category, garmentId: g.id }));
    const existingIds = new Set(
      existingSlots
        .map((s) => s.garmentId)
        .filter((gid): gid is number => gid !== null),
    );
    const incomingSlots = this.outfitService.parseSlotsFromBody(
      body.category,
      body.garmentId,
    );
    for (const slot of incomingSlots) {
      if (slot.garmentId !== null && !existingIds.has(slot.garmentId)) {
        existingSlots.push(slot);
        existingIds.add(slot.garmentId);
      }
    }
    await this.outfitService.update(id, { slots: existingSlots }, userId);
    return reply.redirect(`/outfits/${id}`, 302);
  }

  @Post(':id/selfie')
  async updateSelfie(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('crop') cropParam: string | undefined,
  ) {
    await this.outfitService.updateSelfie(
      id,
      req.files({ limits: { files: 2 } }),
      this.userId(req),
      parseSquareCropParam(cropParam),
    );
    reply.header('HX-Redirect', `/outfits/${id}?selfieSaved=1`);
    return reply.send();
  }

  @Post(':id/selfie/nobg')
  async updateSelfieNobg(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('crop') cropParam: string | undefined,
  ) {
    const nobgPhoto = await req.file();
    await this.outfitService.updateSelfieNobg(
      id,
      nobgPhoto,
      this.userId(req),
      parseSquareCropParam(cropParam),
    );
    reply.header('HX-Redirect', `/outfits/${id}`);
    return reply.send();
  }

  @Delete(':id/selfie')
  @HttpCode(200)
  async removeSelfie(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    await this.outfitService.removeSelfie(id, this.userId(req));
    reply.header('HX-Redirect', `/outfits/${id}`);
    return reply.send();
  }

  @Post(':id/archive')
  async archive(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body()
    body?: { archiveReason?: string; occurredAt?: string; note?: string },
  ) {
    const reason = this.outfitService.parseArchiveReason(body?.archiveReason);
    const occurredAt = this.parseOccurredAt(body?.occurredAt);
    await this.outfitService.archive(
      id,
      this.userId(req),
      reason,
      occurredAt,
      body?.note,
    );
    reply.header('HX-Redirect', '/outfits');
    return reply.send();
  }

  @Post(':id/remove')
  async removeFromOutfits(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body()
    body?: { removalReason?: string; occurredAt?: string; note?: string },
  ) {
    const reason = this.outfitService.parseRemovalReason(body?.removalReason);
    const occurredAt = this.parseOccurredAt(body?.occurredAt);
    await this.outfitService.removeFromOutfits(
      id,
      this.userId(req),
      reason,
      occurredAt,
      body?.note,
    );
    reply.header('HX-Redirect', '/outfits');
    return reply.send();
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    await this.outfitService.remove(id, this.userId(req));
    reply.header('HX-Redirect', '/outfits');
    return reply.send();
  }

  private parseOccurredAt(raw?: string): Date | undefined {
    if (!raw?.trim()) return undefined;
    const parsed = new Date(raw.trim());
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }

  private buildOutfitArchiveReasons(
    i18n: I18nContext,
    includeAuto = true,
  ) {
    return Object.values(OutfitArchiveReason)
      .filter((v) => includeAuto || v !== OutfitArchiveReason.GARMENT_ARCHIVED)
      .map((value) => ({
        value,
        label:
          this.outfitService.resolveArchiveReasonLabel(value, i18n) ?? value,
      }));
  }

  private buildOutfitRemovalReasons(
    i18n: I18nContext,
    includeAuto = true,
  ) {
    return Object.values(OutfitRemovalReason)
      .filter((v) => includeAuto || v !== OutfitRemovalReason.GARMENT_REMOVED)
      .map((value) => ({
        value,
        label:
          this.outfitService.resolveRemovalReasonLabel(value, i18n) ?? value,
      }));
  }

  private resolveHistoryActionLabel(
    action: OutfitStatusAction,
    i18n: I18nContext,
  ): string {
    const keyMap: Record<OutfitStatusAction, string> = {
      [OutfitStatusAction.ARCHIVED]: 'lang.ARCHIVED',
      [OutfitStatusAction.UNARCHIVED]: 'lang.UNARCHIVED',
      [OutfitStatusAction.REMOVED]: 'lang.REMOVED',
      [OutfitStatusAction.RESTORED]: 'lang.RESTORED',
    };
    return i18n.t(keyMap[action]);
  }
}
