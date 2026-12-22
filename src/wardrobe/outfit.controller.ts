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

  @Get()
  @Render('outfits/index')
  async index(
    @Req() req: FastifyRequest,
    @Query('sort') sort?: OutfitSort,
    @Query() query: { tag?: string | string[]; keyword?: string } = {},
  ) {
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
      return {
        id: outfit.id,
        name: outfit.name,
        notes: outfit.notes,
        selfie: outfit.selfie,
        sortLabel: outfit.sortLabel,
        garments: orderOutfitGarments(outfit),
        tags: outfit.tags.getItems(),
        wornDays,
        extraWornDaysCount: Math.max(0, allWornDays.length - wornDays.length),
      };
    });
    return {
      outfits,
      sort: sort || 'newest',
      keyword: query.keyword?.trim() || '',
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
    @Query('garmentId') garmentId?: string,
  ) {
    const userId = this.userId(req);
    const [garments, tagGroups] = await Promise.all([
      this.garmentService.findAll(userId),
      this.garmentService.findAllTagGroups(userId),
    ]);
    const parsedGarmentId = garmentId ? Number(garmentId) : NaN;
    const selectedIds = Number.isInteger(parsedGarmentId)
      ? [parsedGarmentId]
      : [];
    const categoryRows = this.outfitService.buildCategoryRows(
      garments,
      selectedIds,
      i18n,
    );
    return {
      outfit: null,
      scheduleDate: scheduleDate || null,
      returnTo: returnTo || '/outfits',
      categoryRows,
      allCategoryRows: categoryRows,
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
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @I18n() i18n: I18nContext,
  ) {
    if (!category?.trim()) return reply.status(400).send();
    const garments = await this.garmentService.findAll(this.userId(req));
    const items = garments.filter((g) => g.category === category);
    const count = items.length;
    const rawIdx =
      indexStr !== undefined && indexStr !== '' ? parseInt(indexStr) : 1;
    const idx = Math.min(Math.max(isNaN(rawIdx) ? 1 : rawIdx, 0), count);
    const row = this.outfitService.buildRow(category, items, idx, i18n);
    return reply.viewPartial('partials/outfit_row', { row });
  }

  @Get(':id')
  @Render('outfits/show')
  async show(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
  ) {
    const userId = this.userId(req);
    const outfit = await this.outfitService.findOne(id, userId);
    const calendarEntries = await this.calendarService.getEntriesForOutfit(
      id,
      userId,
    );
    const wornDaysCount = calendarEntries.filter((e) => e.isWorn).length;
    const garments = orderOutfitGarments(outfit);
    const outfitTags = formatTagsForView(outfit.tags.getItems(), '/outfits');
    return { outfit, garments, calendarEntries, wornDaysCount, outfitTags };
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
      categoryRows: this.outfitService.buildCategoryRows(
        garments,
        selectedGarmentIds,
        i18n,
        outfit.slots,
      ),
      allCategoryRows: this.outfitService.buildCategoryRows(garments, [], i18n),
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
