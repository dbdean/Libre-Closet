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
    buildCategoryRows: jest.Mock;
    buildRow: jest.Mock;
  };
  let garmentService: {
    findAll: jest.Mock;
    findAllTagGroups: jest.Mock;
    resolveCategoryLabel: jest.Mock;
    resolveColorLabel: jest.Mock;
    resolveColorLabels: jest.Mock;
  };

  const mockI18n = {} as I18nContext;
  const mockReq = { user: { userId: 1 } } as unknown as FastifyRequest;

  beforeEach(async () => {
    outfitService = {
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
      resolveCategoryLabel: jest.fn((c) => c),
      resolveColorLabel: jest.fn((c) => c),
      resolveColorLabels: jest.fn((c) => c ?? ''),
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
      expect(result.pickerColors).toEqual([
        { value: 'blue', label: 'blue' },
        { value: 'white', label: 'white' },
      ]);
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
    it('passes search and filter params to garmentService.findAll', async () => {
      garmentService.findAll.mockResolvedValue([
        {
          id: 5,
          name: 'Linen Shirt',
          category: 'tops',
          brand: 'Uniqlo',
          color: 'white',
          photo: { fileName: 'abc.webp' },
        },
      ]);
      const reply = {
        viewPartial: jest.fn().mockReturnValue('picker-html'),
      } as unknown as FastifyReply;

      await controller.garmentPicker(
        ' linen ',
        'tops',
        'white',
        mockReq,
        reply,
        mockI18n,
      );

      expect(garmentService.findAll).toHaveBeenCalledWith(1, {
        keyword: 'linen',
        category: 'tops',
        color: 'white',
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
              colorLabel: 'white',
              photo: '/file/nobg/abc.webp',
            },
          ],
        },
      );
    });
  });
});
