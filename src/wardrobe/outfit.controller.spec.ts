import { Test, TestingModule } from '@nestjs/testing';
import { I18nContext } from 'nestjs-i18n';
import { FastifyReply, FastifyRequest } from 'fastify';
import { ConditionalAuthGuard } from '../auth/conditional-auth.guard';
import { CalendarService } from './calendar.service';
import { GarmentService } from './garment.service';
import { OutfitController } from './outfit.controller';
import { OutfitService } from './outfit.service';

describe('OutfitController', () => {
  let controller: OutfitController;
  let outfitService: {
    findOne: jest.Mock;
    buildCategoryRows: jest.Mock;
    buildRow: jest.Mock;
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

    const module: TestingModule = await Test.createTestingModule({
      controllers: [OutfitController],
      providers: [
        { provide: OutfitService, useValue: outfitService },
        { provide: GarmentService, useValue: garmentService },
        { provide: CalendarService, useValue: {} },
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
});
