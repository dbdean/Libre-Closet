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

  private buildPickerColors(
    garments: { color?: string }[],
    i18n: I18nContext,
  ) {
    const colorSet = new Set<string>();
    for (const g of garments) {
      if (!g.color) continue;
      for (const part of g.color.split(',')) {
        const trimmed = part.trim();
        if (trimmed) colorSet.add(trimmed);
      }
    }
    return [...colorSet]
      .sort((a, b) => a.localeCompare(b))
      .map((value) => ({
        value,
        label: this.garmentService.resolveColorLabel(value, i18n),
      }));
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
    const [garments, tagGroups] = await Promise.all([
      this.garmentService.findAll(userId),
      this.garmentService.findAllTagGroups(userId),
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
      pickerColors: this.buildPickerColors(garments, i18n),
      tagGroups,
      outfitTags: [],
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
    @Query('keyword') keyword: string | undefined,
    @Query('category') category: string | undefined,
    @Query('color') color: string | undefined,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @I18n() i18n: I18nContext,
  ) {
    const garments = await this.garmentService.findAll(this.userId(req), {
      keyword: keyword?.trim() || undefined,
      category: category?.trim() || undefined,
      color: color?.trim() || undefined,
    });
    const items = garments.map((g) => ({
      id: g.id,
      name: g.name,
      category: g.category,
      categoryLabel: this.garmentService.resolveCategoryLabel(g.category, i18n),
      brand: g.brand || null,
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
    const [outfit, garments, tagGroups] = await Promise.all([
      this.outfitService.findOne(id, userId),
      this.garmentService.findAll(userId),
      this.garmentService.findAllTagGroups(userId),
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
      pickerColors: this.buildPickerColors(garments, i18n),
      tagGroups,
      outfitTags,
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
