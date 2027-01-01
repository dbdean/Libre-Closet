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
import { GarmentColor } from './garment-color.enum';
import { ArchiveReason } from './archive-reason.enum';
import type { SearchGarmentDto } from './dto/search-garment.dto';
import {
  buildActiveTagChips,
  formatTagsForView,
  parseTagStrings,
} from './tag.util';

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
  @Render('outfits/index')
  async index(
    @Req() req: FastifyRequest,
    @Query('sort') sort?: OutfitSort,
    @Query() query: { tag?: string | string[] } = {},
  ) {
    const userId = this.userId(req);
    const parsedTags = parseTagStrings(query.tag);
    const { activeTags, activeTagKeys } = buildActiveTagChips(
      parsedTags,
      '/outfits',
    );
    const [outfits, tagGroups] = await Promise.all([
      this.outfitService.findAll(userId, sort, { tag: query.tag }),
      this.outfitService.findAvailableTagGroups(userId),
    ]);
    return {
      outfits,
      sort: sort || 'newest',
      tagGroups,
      activeTags,
      activeTagKeys,
    };
  }

  @Get('new')
  @Render('outfits/form')
  async newForm(
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
    @Query('scheduleDate') scheduleDate?: string,
    @Query('returnTo') returnTo?: string,
  ) {
    const userId = this.userId(req);
    const [garments, tagGroups, pickerContext] = await Promise.all([
      this.garmentService.findAll(userId),
      this.garmentService.findAllTagGroups(userId),
      this.buildPickerFilterContext(userId, i18n),
    ]);
    const allCategoryRows = this.outfitService.buildCategoryRows(
      garments,
      [],
      i18n,
    );
    return {
      outfit: null,
      scheduleDate: scheduleDate || null,
      returnTo: returnTo || '/outfits',
      hasGarments: garments.length > 0,
      categoryRows: [],
      allCategoryRows,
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
    const garments = await this.garmentService.findAll(this.userId(req));
    const items = garments.filter((g) => g.category === category);
    const count = items.length;
    let idx: number;
    const parsedGarmentId = garmentIdStr ? Number(garmentIdStr) : NaN;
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

  @Get(':id')
  @Render('outfits/show')
  async show(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
  ) {
    const outfit = await this.outfitService.findOne(id, this.userId(req));
    const garments = outfit.garments.getItems();
    const outfitTags = formatTagsForView(outfit.tags.getItems(), '/outfits');
    return { outfit, garments, outfitTags };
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
    const [outfit, garments, tagGroups, pickerContext] = await Promise.all([
      this.outfitService.findOne(id, userId),
      this.garmentService.findAll(userId),
      this.garmentService.findAllTagGroups(userId),
      this.buildPickerFilterContext(userId, i18n),
    ]);
    const selectedGarmentIds = outfit.garments.getItems().map((g) => g.id);
    const outfitTags = formatTagsForView(outfit.tags.getItems(), '/outfits');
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
}
