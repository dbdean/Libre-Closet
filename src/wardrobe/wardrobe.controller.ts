import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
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
import { I18n, I18nContext } from 'nestjs-i18n';
import { ConditionalAuthGuard } from '../auth/conditional-auth.guard';
import { Payload } from '../auth/dto/payload.dto';
import { GarmentCategory } from './garment-category.enum';
import { GarmentColor } from './garment-color.enum';
import { ArchiveReason } from './archive-reason.enum';
import { RemovalReason } from './removal-reason.enum';
import { GarmentStatusAction } from '../dal/entity/garment-status-history.entity';
import { GarmentService } from './garment.service';
import { CalendarService } from './calendar.service';
import { formatTagChipValue, formatTagRaw } from './tag.util';
import { WardrobeShareService } from '../wardrobe-share/wardrobe-share.service';
import { SharePermission } from '../dal/entity/wardrobe-share.entity';
import type { SearchGarmentDto } from './dto/search-garment.dto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { parseSquareCropParam } from '../file/file-service.abstract';
import { orderOutfitGarments } from './outfit-order.util';
import { buildFlatLayItems } from './outfit-flatlay.util';
import {
  WARDROBE_PREFS_COOKIE,
  buildWardrobePrefsRedirectUrl,
} from './wardrobe-prefs.util';

@UseGuards(ConditionalAuthGuard)
@Controller('wardrobe')
export class WardrobeController {
  private readonly logger = new Logger(WardrobeController.name);

  constructor(
    private readonly garmentService: GarmentService,
    private readonly shareService: WardrobeShareService,
    private readonly calendarService: CalendarService,
  ) {}

  private userId(req: any): number | undefined {
    return (req['user'] as Payload | undefined)?.userId;
  }

  private colorOptions(i18n: I18nContext) {
    return (Object.values(GarmentColor) as string[]).map((value) => ({
      value,
      label: this.garmentService.resolveColorLabel(value, i18n),
    }));
  }

  @Get()
  async index(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query() query: SearchGarmentDto,
    @Query('ownerId') ownerId: string | undefined,
    @I18n() i18n: I18nContext,
  ) {
    const cookies = req.cookies as Record<string, string> | undefined;
    const redirectUrl = buildWardrobePrefsRedirectUrl(
      query,
      ownerId,
      cookies?.[WARDROBE_PREFS_COOKIE],
    );
    if (redirectUrl) {
      return reply.redirect(redirectUrl, 302);
    }

    const userId = this.userId(req);
    let viewOwner: number | undefined;
    let sharedWardrobes: any[] = [];
    let canEdit = true;

    if (userId != null) {
      sharedWardrobes = await this.shareService.getInboundShares(userId);
      sharedWardrobes = sharedWardrobes.map((s) => ({
        id: s.id,
        grantorId: s.grantor.unwrap().id,
        grantorName: s.grantor.unwrap().firstName || s.grantor.unwrap().email,
        permission: s.permission,
      }));
    }

    if (ownerId && userId != null) {
      viewOwner = parseInt(ownerId, 10);
      if (viewOwner === userId) {
        viewOwner = undefined;
      } else {
        const canView = await this.shareService.canView(userId, viewOwner);
        if (!canView) throw new ForbiddenException();
        const perm = await this.shareService.getSharePermission(
          userId,
          viewOwner,
        );
        canEdit = perm === SharePermission.MANAGE;
      }
    }

    const [garments, filters, initialAvailableFilters] = await Promise.all([
      this.garmentService.findAll(userId, query, viewOwner),
      this.garmentService.findAvailableFilters(viewOwner ?? userId),
      this.garmentService.findAvailableFiltersForQuery(
        userId,
        query,
        viewOwner,
      ),
    ]);
    const buildValueChips = (
      field: 'category' | 'color' | 'size',
      raw: string | string[] | undefined,
      labelFn: (v: string) => string,
    ) => {
      const items = (Array.isArray(raw) ? raw : raw ? [raw] : [])
        .map((s) => s.trim())
        .filter(Boolean);
      return items.map((item, idx) => {
        const negated = item.startsWith('!');
        const val = negated ? item.slice(1).trim() : item;
        const params = new URLSearchParams();
        if (query.keyword) params.set('keyword', query.keyword);
        if (query.archived) params.set('archived', query.archived);
        if (viewOwner) params.set('ownerId', String(viewOwner));
        for (const [k, v] of [
          ['category', query.category],
          ['color', query.color],
          ['size', query.size],
        ] as const) {
          const list = Array.isArray(v) ? v : v ? [v] : [];
          list.forEach((entry, entryIdx) => {
            if (k === field && entryIdx === idx) return;
            if (entry.trim()) params.append(k, entry.trim());
          });
        }
        const qs = params.toString();
        return {
          raw: item,
          value: val,
          label: labelFn(val),
          negated,
          removeUrl: qs ? `/wardrobe?${qs}` : '/wardrobe',
        };
      });
    };

    const activeCategoryChips = buildValueChips('category', query.category, (v) =>
      this.garmentService.resolveCategoryLabel(v, i18n),
    );
    const activeColorChips = buildValueChips('color', query.color, (v) =>
      v === '__none__'
        ? 'color: None'
        : this.garmentService.resolveColorLabel(v, i18n),
    );
    const activeSizeChips = buildValueChips('size', query.size, (v) =>
      v === '__none__' ? 'size: None' : v,
    );

    const availableCategories = filters.categories.map((value) => ({
      value,
      label: this.garmentService.resolveCategoryLabel(value, i18n),
    }));
    const archiveReasons = this.buildArchiveReasons(i18n);
    const removalReasons = this.buildRemovalReasons(i18n);
    const activeArchiveReasonLabel = query.archiveReason
      ? this.garmentService.resolveArchiveReasonLabel(query.archiveReason, i18n)
      : undefined;
    const activeRemovalReasonLabel = query.removalReason
      ? this.garmentService.resolveRemovalReasonLabel(query.removalReason, i18n)
      : undefined;
    for (const g of garments) {
      if (g.archiveReason) {
        (g as unknown as { archiveReasonLabel?: string }).archiveReasonLabel =
          this.garmentService.resolveArchiveReasonLabel(g.archiveReason, i18n);
      }
      if (g.removalReason) {
        (g as unknown as { removalReasonLabel?: string }).removalReasonLabel =
          this.garmentService.resolveRemovalReasonLabel(g.removalReason, i18n);
      }
    }
    const activeParsedTags = this.garmentService.parseTagStrings(query.tag);
    const activeTags = activeParsedTags.map((t, idx) => {
      const raw = formatTagRaw(t);
      const params = new URLSearchParams();
      if (query.keyword) params.set('keyword', query.keyword);
      for (const [k, v] of [
        ['category', query.category],
        ['color', query.color],
        ['size', query.size],
      ] as const) {
        if (!v) continue;
        for (const item of Array.isArray(v) ? v : [v]) {
          if (item) params.append(k, item);
        }
      }
      if (query.archived) params.set('archived', query.archived);
      if (query.archiveReason) params.set('archiveReason', query.archiveReason);
      if (query.sort) params.set('sort', query.sort);
      if (viewOwner) params.set('ownerId', String(viewOwner));
      activeParsedTags.forEach((other, otherIdx) => {
        if (otherIdx !== idx) {
          params.append('tag', formatTagRaw(other));
        }
      });
      return {
        raw,
        namespace: t.namespace ?? null,
        value: formatTagChipValue(t),
        negated: Boolean(t.negated),
        removeUrl: `/wardrobe?${params.toString()}`,
      };
    });
    const locals = (reply as any).locals ?? {};
    return reply.view('wardrobe/index', {
      layout: 'layout',
      ...locals,
      garments,
      availableCategories,
      colors: this.colorOptions(i18n),
      colorValues: Object.values(GarmentColor),
      availableSizes: filters.sizes,
      initialAvailableFilters,
      archiveReasons,
      removalReasons,
      activeArchiveReasonLabel,
      tagGroups: filters.tagGroups,
      activeTags,
      activeTagKeys: activeTags.map((t) => t.raw),
      activeRemovalReasonLabel,
      search: query,
      activeCategoryChips,
      activeColorChips,
      activeSizeChips,
      activeFilterKeys: {
        category: activeCategoryChips.map((c) => c.raw),
        color: activeColorChips.map((c) => c.raw),
        size: activeSizeChips.map((c) => c.raw),
      },
      sharedWardrobes,
      viewOwner: viewOwner ?? null,
      canEdit,
    });
  }

  @Get('filters')
  async availableFilters(
    @Req() req: FastifyRequest,
    @Query() query: SearchGarmentDto,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    let viewOwner: number | undefined;
    if (ownerId && userId != null) {
      const parsed = parseInt(ownerId, 10);
      if (parsed !== userId) {
        const canView = await this.shareService.canView(userId, parsed);
        if (!canView) throw new ForbiddenException();
        viewOwner = parsed;
      }
    }
    return this.garmentService.findAvailableFiltersForQuery(
      userId,
      query,
      viewOwner,
    );
  }

  @Get('new')
  @Render('wardrobe/form')
  async newForm(
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;
    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }
    const filters = await this.garmentService.findAvailableFilters(
      viewOwner ?? userId,
    );
    const enumValues = Object.values(GarmentCategory) as string[];
    const customCategories = filters.categories.filter(
      (c) => !enumValues.includes(c),
    );
    const categories = [...enumValues, ...customCategories].map((value) => ({
      value,
      label: this.garmentService.resolveCategoryLabel(value, i18n),
    }));
    return {
      categories,
      colors: Object.values(GarmentColor),
      tagGroups: filters.tagGroups,
      garmentTags: [],
      garment: null,
      viewOwner,
    };
  }

  @Post()
  async create(
    @Body()
    body: {
      name?: string;
      category: string;
      brand?: string;
      color?: string | string[];
      size?: string;
      notes?: string;
      washingDetails?: string;
      dateAquired?: string;
      cost?: string;
      archiveReason?: string;
      tags?: string | string[];
    },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    // Fastify gives string if one checkbox, string[] if multiple — normalise both
    const rawColors = Array.isArray(body.color)
      ? body.color
      : (body.color
          ?.split(',')
          .map((c) => c.trim())
          .filter(Boolean) ?? []);

    const garment = await this.garmentService.create(
      {
        name: body.name,
        category: body.category,
        brand: body.brand,
        color: rawColors.join(','),
        size: body.size,
        notes: body.notes,
        washingDetails: body.washingDetails,
        dateAquired: body.dateAquired,
        cost: body.cost,
        archiveReason: body.archiveReason,
        tags: body.tags,
      },
      viewOwner ?? userId,
    );

    const params = new URLSearchParams({ created: '1' });
    if (viewOwner) params.set('ownerId', String(viewOwner));
    return reply.redirect(`/wardrobe/${garment.id}?${params}`, 302);
  }

  @Get(':id')
  @Render('wardrobe/show')
  async show(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('ownerId') ownerId: string | undefined,
    @Query('created') created: string | undefined,
    @Query('photoSaved') photoSaved: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;
    const garment = await this.garmentService.findOne(id, userId, viewOwner);

    let canEdit = true;
    let canDelete = true;
    let canClone = true;
    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const perm = await this.shareService.getSharePermission(
        userId,
        viewOwner,
      );
      canEdit = perm === SharePermission.MANAGE;
      canClone = perm === SharePermission.MANAGE;
      canDelete = false;
    } else if (userId != null && garment.owner?.id !== userId) {
      canEdit = false;
      canDelete = false;
      canClone = false;
    }

    const garmentTags = garment.tags.getItems().map((t) => {
      const raw = t.namespace ? `${t.namespace}:${t.value}` : t.value;
      const params = new URLSearchParams({ tag: raw });
      if (viewOwner) params.set('ownerId', String(viewOwner));
      return {
        namespace: t.namespace ?? null,
        value: t.value,
        raw,
        filterUrl: `/wardrobe?${params.toString()}`,
      };
    });

    const isOwnGarment = userId == null || garment.owner?.id === userId;
    const garmentOutfits = await this.buildGarmentOutfits(
      garment,
      isOwnGarment,
      i18n,
      userId,
    );
    const garmentSelfies = garmentOutfits.filter((o) => o.selfie != null);

    const wearOwnerId =
      userId != null
        ? viewOwner != null && viewOwner !== userId
          ? viewOwner
          : userId
        : undefined;
    const wearCount =
      garment.cost != null
        ? await this.garmentService.getGarmentWearCount(id, wearOwnerId)
        : 0;
    const costLabel =
      garment.cost != null
        ? this.garmentService.formatCost(garment.cost)
        : undefined;
    const costPerWearLabel =
      garment.cost != null
        ? wearCount > 0
          ? `${this.garmentService.formatCost(garment.cost / wearCount)} (${wearCount} ${wearCount === 1 ? 'wear' : 'wears'})`
          : '— (never worn)'
        : undefined;

    const statusHistory = [...garment.statusHistory.getItems()]
      .sort((a, b) => {
        const diff = b.occurredAt.getTime() - a.occurredAt.getTime();
        return diff !== 0 ? diff : b.id - a.id;
      })
      .map((entry) => ({
        id: entry.id,
        action: entry.action,
        actionLabel: this.resolveHistoryActionLabel(entry.action, i18n),
        reasonLabel: this.garmentService.resolveHistoryReasonLabel(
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

    return {
      garment,
      garmentTags,
      garmentOutfits,
      garmentSelfies,
      isOwnGarment,
      costLabel,
      costPerWearLabel,
      categoryLabel: this.garmentService.resolveCategoryLabel(
        garment.category,
        i18n,
      ),
      colorsLabel: this.garmentService.resolveColorLabels(garment.color, i18n),
      archiveReasonLabel: this.garmentService.resolveArchiveReasonLabel(
        garment.archiveReason,
        i18n,
      ),
      archivedAtLabel: garment.archivedAt
        ? garment.archivedAt.toLocaleDateString(i18n.lang || 'en-GB', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })
        : null,
      removalReasonLabel: this.garmentService.resolveRemovalReasonLabel(
        garment.removalReason,
        i18n,
      ),
      removedAtLabel: garment.removedAt
        ? garment.removedAt.toLocaleDateString(i18n.lang || 'en-GB', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          })
        : null,
      archiveReasons: this.buildArchiveReasons(i18n),
      removalReasons: this.buildRemovalReasons(i18n),
      statusHistory,
      todayDate: new Date().toISOString().slice(0, 10),
      canEdit,
      canDelete,
      canHardDelete: canDelete && garment.outfits.length === 0,
      inOutfitCount: garment.outfits.length,
      canClone,
      viewOwner: viewOwner ?? null,
      justCreated: created === '1',
      justSavedPhoto: photoSaved === '1',
    };
  }

  @Get(':id/edit')
  @Render('wardrobe/form')
  async editForm(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    const [garment, filters] = await Promise.all([
      this.garmentService.findOne(id, userId, viewOwner),
      this.garmentService.findAvailableFilters(viewOwner ?? userId),
    ]);
    const enumValues = Object.values(GarmentCategory) as string[];
    const customCategories = filters.categories.filter(
      (c) => !enumValues.includes(c),
    );
    const categories = [...enumValues, ...customCategories].map((value) => ({
      value,
      label: this.garmentService.resolveCategoryLabel(value, i18n),
    }));
    const colorEnumValues = Object.values(GarmentColor) as string[];
    const savedColors =
      garment.color
        ?.split(',')
        .map((c) => c.trim())
        .filter(Boolean) ?? [];
    const customColors = savedColors.filter(
      (c) => !colorEnumValues.includes(c),
    );

    const garmentTags = garment.tags.getItems().map((t) => ({
      namespace: t.namespace ?? null,
      value: t.value,
      raw: t.namespace ? `${t.namespace}:${t.value}` : t.value,
    }));

    const isOwnGarment = userId == null || garment.owner?.id === userId;
    const garmentOutfits = await this.buildGarmentOutfits(
      garment,
      isOwnGarment,
      i18n,
      userId,
    );

    return {
      garment,
      garmentTags,
      garmentOutfits,
      isOwnGarment,
      tagGroups: filters.tagGroups,
      categories,
      colors: this.colorOptions(i18n),
      colorValues: colorEnumValues,
      customColors,
      archiveReasons: this.buildArchiveReasons(i18n),
      removalReasons: this.buildRemovalReasons(i18n),
      archivedAtInput: garment.archivedAt
        ? garment.archivedAt.toISOString().slice(0, 10)
        : '',
      removedAtInput: garment.removedAt
        ? garment.removedAt.toISOString().slice(0, 10)
        : '',
      viewOwner: viewOwner ?? null,
    };
  }

  @Get(':id/clone')
  @Render('wardrobe/form')
  async cloneForm(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;
    const [garment, filters] = await Promise.all([
      this.garmentService.findOne(id, userId, viewOwner),
      this.garmentService.findAvailableFilters(viewOwner ?? userId),
    ]);
    const enumValues = Object.values(GarmentCategory) as string[];
    const customCategories = filters.categories.filter(
      (c) => !enumValues.includes(c),
    );
    const categories = [...enumValues, ...customCategories].map((value) => ({
      value,
      label: this.garmentService.resolveCategoryLabel(value, i18n),
    }));
    const garmentTags = garment.tags.getItems().map((t) => ({
      namespace: t.namespace ?? null,
      value: t.value,
      raw: t.namespace ? `${t.namespace}:${t.value}` : t.value,
    }));

    const isOwnGarment = userId == null || garment.owner?.id === userId;
    const garmentOutfits = await this.buildGarmentOutfits(
      garment,
      isOwnGarment,
      i18n,
      userId,
    );

    return {
      garment,
      garmentTags,
      garmentOutfits,
      isOwnGarment,
      tagGroups: filters.tagGroups,
      isClone: true,
      cloneName: garment.name ? `${garment.name} (cloned)` : undefined,
      categories,
      colors: this.colorOptions(i18n),
      colorValues: Object.values(GarmentColor),
      viewOwner: viewOwner ?? null,
    };
  }

  @Post(':id/clone')
  async cloneCreate(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      name?: string;
      category: string;
      brand?: string;
      color?: GarmentColor;
      size?: string;
      notes?: string;
      tags?: string | string[];
    },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;
    // Verify the requesting user has access to the source garment
    await this.garmentService.findOne(id, userId, viewOwner);
    const cloned = await this.garmentService.clone(
      id,
      {
        name: body.name,
        category: body.category,
        brand: body.brand,
        color: Array.isArray(body.color) ? body.color.join(',') : body.color,
        size: body.size,
        notes: body.notes,
        tags: body.tags ?? [],
      },
      userId,
    );
    return reply.redirect(`/wardrobe/${cloned.id}`, 302);
  }

  @Post(':id')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @Body()
    body: {
      name?: string;
      category?: string;
      brand?: string;
      color?: GarmentColor;
      size?: string;
      notes?: string;
      washingDetails?: string;
      dateAquired?: string;
      cost?: string;
      archiveReason?: string;
      tags?: string | string[];
      archivedAt?: string;
      removalReason?: string;
      removedAt?: string;
    },
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    await this.garmentService.update(
      id,
      {
        name: body.name,
        category: body.category,
        brand: body.brand,
        color: Array.isArray(body.color) ? body.color.join(',') : body.color,
        size: body.size,
        notes: body.notes,
        washingDetails: body.washingDetails,
        dateAquired: body.dateAquired,
        cost: body.cost,
        archiveReason: body.archiveReason,
        tags: body.tags ?? [],
        archivedAt: body.archivedAt,
        removalReason: body.removalReason,
        removedAt: body.removedAt,
      },
      viewOwner ?? userId,
      userId,
    );
    const redirectSuffix = viewOwner ? `?ownerId=${viewOwner}` : '';
    return reply.redirect(`/wardrobe/${id}${redirectSuffix}`, 302);
  }

  @Post(':id/photo')
  async uploadPhoto(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
    @Query('crop') cropParam: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    await this.garmentService.update(
      id,
      {
        files: req.files({ limits: { files: 2 } }),
        crop: parseSquareCropParam(cropParam),
      },
      viewOwner ?? userId,
      userId,
    );
    const params = new URLSearchParams({ photoSaved: '1' });
    if (viewOwner) params.set('ownerId', String(viewOwner));
    reply.header('HX-Redirect', `/wardrobe/${id}?${params}`);
    return reply.send();
  }

  @Delete(':id/photo')
  @HttpCode(200)
  async removePhoto(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    await this.garmentService.removePhoto(id, viewOwner ?? userId, userId);
    const redirectSuffix = viewOwner ? `?ownerId=${viewOwner}` : '';
    reply.header('HX-Redirect', `/wardrobe/${id}${redirectSuffix}`);
    return reply.send();
  }

  @Post(':id/photo/rotate')
  async rotatePhoto(
    @Param('id', ParseIntPipe) id: number,
    @Query('degrees') degrees: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    await this.garmentService.rotatePhoto(
      id,
      parseInt(degrees ?? '', 10),
      viewOwner ?? userId,
      userId,
    );
    const redirectSuffix = viewOwner ? `?ownerId=${viewOwner}` : '';
    reply.header('HX-Redirect', `/wardrobe/${id}${redirectSuffix}`);
    return reply.send();
  }

  @Post(':id/archive')
  async archive(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
    @Body()
    body?: { archiveReason?: string; occurredAt?: string; note?: string },
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    // Archive/unarchive is only allowed for the owner
    if (viewOwner != null && viewOwner !== userId) {
      throw new ForbiddenException();
    }

    const reason = this.garmentService.parseArchiveReason(body?.archiveReason);
    const occurredAt = this.parseOccurredAt(body?.occurredAt);
    await this.garmentService.archive(
      id,
      userId,
      reason,
      occurredAt,
      body?.note,
    );
    const redirectSuffix = viewOwner ? `?ownerId=${viewOwner}` : '';
    reply.header('HX-Redirect', `/wardrobe${redirectSuffix}`);
    return reply.send();
  }

  @Post(':id/remove')
  async removeFromWardrobe(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
    @Body()
    body?: { removalReason?: string; occurredAt?: string; note?: string },
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    // Remove/restore is only allowed for the owner
    if (viewOwner != null && viewOwner !== userId) {
      throw new ForbiddenException();
    }

    const reason = this.garmentService.parseRemovalReason(body?.removalReason);
    const occurredAt = this.parseOccurredAt(body?.occurredAt);
    await this.garmentService.removeFromWardrobe(
      id,
      userId,
      reason,
      occurredAt,
      body?.note,
    );
    const redirectSuffix = viewOwner ? `?ownerId=${viewOwner}` : '';
    reply.header('HX-Redirect', `/wardrobe${redirectSuffix}`);
    return reply.send();
  }

  private parseOccurredAt(raw?: string): Date | undefined {
    if (!raw?.trim()) return undefined;
    const parsed = new Date(raw.trim());
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }

  private async buildGarmentOutfits(
    garment: { outfits: { getItems: () => any[] } },
    isOwnGarment: boolean,
    i18n: I18nContext,
    userId?: number,
  ) {
    const outfitItems = isOwnGarment ? [...garment.outfits.getItems()] : [];
    const wornSummary = isOwnGarment
      ? await this.calendarService.getWornSummaryByOutfitIds(
          outfitItems.map((o) => o.id),
          userId,
        )
      : new Map<number, { count: number; latestWornAt: Date }>();

    outfitItems.sort((a, b) => {
      const wornA = wornSummary.get(a.id)?.latestWornAt.getTime() ?? -1;
      const wornB = wornSummary.get(b.id)?.latestWornAt.getTime() ?? -1;
      if (wornB !== wornA) return wornB - wornA;
      return a.id - b.id;
    });

    return outfitItems.map((o) => {
      const worn = wornSummary.get(o.id);
      let wornText = i18n.t('lang.OUTFIT_NEVER_WORN');
      if (worn) {
        const formattedDate = worn.latestWornAt.toLocaleDateString(
          i18n.lang || 'en-GB',
          {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
          },
        );
        if (worn.count === 1) {
          wornText = i18n.t('lang.OUTFIT_WORN_ON', {
            args: { date: formattedDate },
          });
        } else {
          const others = worn.count - 1;
          wornText =
            others === 1
              ? i18n.t('lang.OUTFIT_WORN_ON_AND_ONE_OTHER', {
                  args: { date: formattedDate },
                })
              : i18n.t('lang.OUTFIT_WORN_ON_AND_OTHERS', {
                  args: { date: formattedDate, count: others },
                });
        }
      }
      const flatLay = buildFlatLayItems(o);
      const items = o.garments?.getItems?.() ?? [];
      const effectiveRemoved = Boolean(
        o.removed || items.some((g: any) => g.removed),
      );
      const effectiveArchived =
        !effectiveRemoved &&
        Boolean(o.archived || items.some((g: any) => g.archived));
      return {
        id: o.id,
        name: o.name?.trim() ? o.name : null,
        notes: o.notes ?? null,
        wornText,
        archived: effectiveArchived,
        removed: effectiveRemoved,
        selfie: o.selfie ? { fileName: o.selfie.fileName } : null,
        hasFlatLay: flatLay.hasFlatLay,
        flatLayItems: flatLay.items,
        garments: orderOutfitGarments(o).map((g: any) => ({
          id: g.id,
          name: g.name,
          archived: Boolean(g.archived),
          archiveReason: g.archiveReason ?? null,
          removed: Boolean(g.removed),
          removalReason: g.removalReason ?? null,
          photo: g.photo ? { fileName: g.photo.fileName } : null,
        })),
      };
    });
  }

  private buildArchiveReasons(i18n: I18nContext) {
    return Object.values(ArchiveReason).map((value) => ({
      value,
      label: this.garmentService.resolveArchiveReasonLabel(value, i18n) ?? value,
    }));
  }

  private buildRemovalReasons(i18n: I18nContext) {
    return Object.values(RemovalReason).map((value) => ({
      value,
      label: this.garmentService.resolveRemovalReasonLabel(value, i18n) ?? value,
    }));
  }

  private resolveHistoryActionLabel(
    action: GarmentStatusAction,
    i18n: I18nContext,
  ): string {
    const keyMap: Record<GarmentStatusAction, string> = {
      [GarmentStatusAction.ARCHIVED]: 'lang.ARCHIVED',
      [GarmentStatusAction.UNARCHIVED]: 'lang.UNARCHIVED',
      [GarmentStatusAction.REMOVED]: 'lang.REMOVED',
      [GarmentStatusAction.RESTORED]: 'lang.RESTORED',
    };
    return i18n.t(keyMap[action]);
  }

  @Post(':id/nobg')
  async updateNobg(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
    @Query('crop') cropParam: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    if (userId != null && viewOwner != null && viewOwner !== userId) {
      const canManage = await this.shareService.canManage(userId, viewOwner);
      if (!canManage) throw new ForbiddenException();
    }

    const nobgPhoto = await req.file();
    await this.garmentService.updateNobg(
      id,
      nobgPhoto,
      viewOwner ?? userId,
      userId,
      parseSquareCropParam(cropParam),
    );
    const redirectSuffix = viewOwner ? `?ownerId=${viewOwner}` : '';
    reply.header('HX-Redirect', `/wardrobe/${id}${redirectSuffix}`);
    return reply.send();
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Query('ownerId') ownerId: string | undefined,
  ) {
    const userId = this.userId(req);
    const viewOwner = ownerId ? parseInt(ownerId, 10) : undefined;

    // Delete is only allowed for the owner
    if (viewOwner != null && viewOwner !== userId) {
      throw new ForbiddenException();
    }

    await this.garmentService.remove(id, userId);
    reply.header('HX-Redirect', '/wardrobe');
    return reply.send();
  }
}
