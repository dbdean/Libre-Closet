import { Test, TestingModule } from '@nestjs/testing';
import { I18nContext } from 'nestjs-i18n';
import { FastifyReply, FastifyRequest } from 'fastify';
import { ConditionalAuthGuard } from '../auth/conditional-auth.guard';
import { CalendarService } from './calendar.service';

jest.mock('./calendar.service', () => ({ CalendarService: class {} }));
import { GarmentService } from './garment.service';
import { OutfitController } from './outfit.controller';
import { OutfitService } from './outfit.service';

describe('OutfitController', () => {
  let controller: OutfitController;
  let outfitService: {
    findOne: jest.Mock;
    findAll: jest.Mock;
    findAvailableTagGroups: jest.Mock;
    getEffectiveStatus: jest.Mock;
    resolveArchiveReasonLabel: jest.Mock;
    resolveRemovalReasonLabel: jest.Mock;
    buildCategoryRows: jest.Mock;
    buildRow: jest.Mock;
  };
  let calendarService: {
    getWornDatesByOutfitIds: jest.Mock;
  };
  let garmentService: {
    findAll: jest.Mock;
    findAllTagGroups: jest.Mock;
    findAvailableFilters: jest.Mock;
    findAvailableFiltersForQuery: jest.Mock;
    resolveCategoryLabel: jest.Mock;
    resolveColorLabel: jest.Mock;
    resolveColorLabels: jest.Mock;
    resolveArchiveReasonLabel: jest.Mock;
  };

  const mockI18n = {} as I18nContext;
  const mockReq = { user: { userId: 1 } } as unknown as FastifyRequest;

  beforeEach(async () => {
    outfitService = {
      findOne: jest.fn(),
      findAll: jest.fn().mockResolvedValue([]),
      findAvailableTagGroups: jest.fn().mockResolvedValue([]),
      getEffectiveStatus: jest.fn().mockReturnValue({
        archived: false,
        archiveReason: null,
        removed: false,
        removalReason: null,
      }),
      resolveArchiveReasonLabel: jest.fn((r) => r),
      resolveRemovalReasonLabel: jest.fn((r) => r),
      buildCategoryRows: jest.fn().mockReturnValue([]),
      buildRow: jest.fn((category, items, idx) => ({
        value: category,
        label: category,
        garmentCount: items.length,
        currentIndex: idx,
        garmentId: idx > 0 ? (items[idx - 1]?.id ?? null) : null,
      })),
    };
    garmentService = {
      findAll: jest.fn().mockResolvedValue([]),
      findAllTagGroups: jest.fn().mockResolvedValue([]),
      findAvailableFilters: jest.fn().mockResolvedValue({
        brands: [],
        sizes: ['Medium'],
        categories: ['tops', 'bottoms'],
        tagGroups: [{ namespace: 'season', values: ['summer'] }],
      }),
      findAvailableFiltersForQuery: jest.fn().mockResolvedValue({
        categories: ['tops', 'bottoms'],
        colors: ['white', 'blue'],
        hasNoColor: false,
        sizes: ['Medium'],
        hasNoSize: false,
        availableTags: ['season:summer'],
        noneTagNamespaces: [],
        archiveReasons: [],
      }),
      resolveCategoryLabel: jest.fn((c) => c),
      resolveColorLabel: jest.fn((c) => c),
      resolveColorLabels: jest.fn((c) => c ?? ''),
      resolveArchiveReasonLabel: jest.fn((r) => r),
    };

    calendarService = {
      getWornDatesByOutfitIds: jest.fn().mockResolvedValue(new Map()),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [OutfitController],
      providers: [
        { provide: OutfitService, useValue: outfitService },
        { provide: GarmentService, useValue: garmentService },
        { provide: CalendarService, useValue: calendarService },
      ],
    })
      .overrideGuard(ConditionalAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(OutfitController);
  });

  describe('newForm', () => {
    it('starts with empty categoryRows even when garments exist', async () => {
      const garments = [
        { id: 1, name: 'White Tee', category: 'tops', color: 'white' },
        { id: 2, name: 'Blue Jeans', category: 'bottoms', color: 'blue' },
      ];
      garmentService.findAll.mockResolvedValue(garments);
      outfitService.buildCategoryRows.mockReturnValue([
        { value: 'tops', label: 'Tops', garmentCount: 1 },
        { value: 'bottoms', label: 'Bottoms', garmentCount: 1 },
      ]);

      const result = await controller.newForm(mockReq, mockI18n);

      expect(result.hasGarments).toBe(true);
      expect(result.categoryRows).toEqual([]);
      expect(result.allCategoryRows).toHaveLength(2);
      expect(result.availableCategories).toEqual([
        { value: 'tops', label: 'tops' },
        { value: 'bottoms', label: 'bottoms' },
      ]);
      expect(result.availableSizes).toEqual(['Medium']);
      expect(result.pickerTagGroups).toEqual([
        { namespace: 'season', values: ['summer'] },
      ]);
      expect(result.pickerSearch).toEqual({ sort: 'acquired_desc' });
    });

    it('sets hasGarments to false when wardrobe is empty', async () => {
      garmentService.findAll.mockResolvedValue([]);
      outfitService.buildCategoryRows.mockReturnValue([]);

      const result = await controller.newForm(mockReq, mockI18n);

      expect(result.hasGarments).toBe(false);
      expect(result.categoryRows).toEqual([]);
    });
  });

  describe('rowFragment', () => {
    it('selects the requested garmentId within its category', async () => {
      const garments = [
        { id: 10, name: 'Tee A', category: 'tops' },
        { id: 20, name: 'Tee B', category: 'tops' },
        { id: 30, name: 'Jeans', category: 'bottoms' },
      ];
      garmentService.findAll.mockResolvedValue(garments);
      const reply = {
        viewPartial: jest.fn().mockReturnValue('html'),
        status: jest.fn().mockReturnThis(),
        send: jest.fn(),
      } as unknown as FastifyReply;

      await controller.rowFragment(
        'tops',
        '',
        '20',
        mockReq,
        reply,
        mockI18n,
      );

      expect(outfitService.buildRow).toHaveBeenCalledWith(
        'tops',
        [garments[0], garments[1]],
        2,
        mockI18n,
      );
      expect(reply.viewPartial).toHaveBeenCalledWith('partials/outfit_row', {
        row: expect.objectContaining({ garmentId: 20, currentIndex: 2 }),
      });
    });
  });

  describe('garmentPicker', () => {
    it('passes search, filter, and sort params to garmentService.findAll', async () => {
      garmentService.findAll.mockResolvedValue([
        {
          id: 5,
          name: 'Linen Shirt',
          category: 'tops',
          brand: 'Uniqlo',
          color: 'white',
          sortLabel: '3 wears',
          archived: true,
          archiveReason: 'in_storage',
          photo: { fileName: 'abc.webp' },
        },
      ]);
      const reply = {
        viewPartial: jest.fn().mockReturnValue('picker-html'),
      } as unknown as FastifyReply;

      await controller.garmentPicker(
        {
          keyword: ' linen ',
          category: 'tops',
          color: '!black',
          size: 'Medium',
          tag: ['season:summer'],
          archived: 'true',
          archiveReason: 'in_storage',
          sort: 'most_worn',
        },
        mockReq,
        reply,
        mockI18n,
      );

      expect(garmentService.findAll).toHaveBeenCalledWith(1, {
        keyword: 'linen',
        category: 'tops',
        color: '!black',
        size: 'Medium',
        tag: ['season:summer'],
        archived: 'true',
        archiveReason: 'in_storage',
        sort: 'most_worn',
      });
      expect(reply.viewPartial).toHaveBeenCalledWith(
        'partials/outfit_garment_picker',
        {
          garments: [
            {
              id: 5,
              name: 'Linen Shirt',
              category: 'tops',
              categoryLabel: 'tops',
              brand: 'Uniqlo',
              sortLabel: '3 wears',
              archived: true,
              archiveReasonLabel: 'in_storage',
              colorLabel: 'white',
              photo: '/file/nobg/abc.webp',
            },
          ],
        },
      );
    });
  });

  describe('editForm', () => {
    it('queries all garments (including archived and removed) so active garments populate the builder', async () => {
      const activeGarment = {
        id: 1,
        name: 'White Tee',
        category: 'tops',
        archived: false,
        removed: false,
        photo: { fileName: 'tee.webp' },
      };
      const removedGarment = {
        id: 2,
        name: 'Old Jeans',
        category: 'bottoms',
        archived: false,
        removed: true,
        photo: null,
      };
      const unselectedArchived = {
        id: 3,
        name: 'Stored Coat',
        category: 'outerwear',
        archived: true,
        removed: false,
        photo: null,
      };
      outfitService.findOne.mockResolvedValue({
        id: 42,
        name: 'Casual Fit',
        slots: [{ category: 'bottoms', garmentId: 2 }],
        garments: { getItems: () => [removedGarment] },
        tags: { getItems: () => [] },
      });
      garmentService.findAll.mockResolvedValue([
        activeGarment,
        removedGarment,
        unselectedArchived,
      ]);

      const result = await controller.editForm(42, mockReq, mockI18n);

      expect(garmentService.findAll).toHaveBeenCalledWith(1, {
        archived: 'all',
        removed: 'all',
      });
      expect(result.hasGarments).toBe(true);
      expect(outfitService.buildCategoryRows).toHaveBeenCalledWith(
        [activeGarment, removedGarment],
        [2],
        mockI18n,
        [{ category: 'bottoms', garmentId: 2 }],
      );
    });
  });

  describe('index', () => {
    it('redirects to saved sort and filters from lc_outfits_prefs cookie', async () => {
      const req = {
        user: { userId: 1 },
        cookies: {
          lc_outfits_prefs: JSON.stringify({
            sort: 'most_worn',
            filters: { keyword: 'linen', tag: ['season:summer'] },
          }),
        },
      } as unknown as FastifyRequest;
      const reply = {
        redirect: jest.fn().mockReturnThis(),
        view: jest.fn().mockReturnThis(),
      } as unknown as FastifyReply;

      await controller.index(req, reply, mockI18n, undefined, {});

      expect(reply.redirect).toHaveBeenCalledWith(
        '/outfits?sort=most_worn&keyword=linen&tag=season%3Asummer',
        302,
      );
      expect(reply.view).not.toHaveBeenCalled();
    });

    it('renders outfits/index when query already specifies filters or no cookie is set', async () => {
      const reply = {
        redirect: jest.fn().mockReturnThis(),
        view: jest.fn().mockReturnThis(),
      } as unknown as FastifyReply;

      await controller.index(mockReq, reply, mockI18n, 'name_asc', {
        sort: 'name_asc',
        keyword: 'casual',
      });

      expect(reply.redirect).not.toHaveBeenCalled();
      expect(reply.view).toHaveBeenCalledWith(
        'outfits/index',
        expect.objectContaining({
          sort: 'name_asc',
          keyword: 'casual',
        }),
      );
    });
  });
});
