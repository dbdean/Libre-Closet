import {
  buildFlatLayItems,
  getDefaultFlatLayTransform,
  hasFlatLayPositions,
  sanitizeOutfitSlot,
} from './outfit-flatlay.util';
import { GarmentCategory } from './garment-category.enum';

describe('outfit-flatlay.util', () => {
  describe('sanitizeOutfitSlot', () => {
    it('clamps position, rotation, scale, and zIndex to valid ranges', () => {
      const slot = sanitizeOutfitSlot({
        category: 'tops',
        garmentId: '42',
        position: { x: -50, y: 1200 },
        rotation: 420,
        scale: 5,
        zIndex: 0,
      });

      expect(slot).toEqual({
        category: 'tops',
        garmentId: 42,
        position: { x: 0, y: 1000 },
        rotation: 360,
        scale: 2.5,
        zIndex: 1,
      });
    });

    it('returns null for non-object input', () => {
      expect(sanitizeOutfitSlot(null)).toBeNull();
      expect(sanitizeOutfitSlot('bad')).toBeNull();
    });
  });

  describe('hasFlatLayPositions', () => {
    it('returns false for legacy slots without positions', () => {
      expect(
        hasFlatLayPositions([{ category: 'tops', garmentId: 1 }]),
      ).toBe(false);
    });

    it('returns true when at least one slot has finite coordinates', () => {
      expect(
        hasFlatLayPositions([
          { category: 'tops', garmentId: 1, position: { x: 400, y: 300 } },
        ]),
      ).toBe(true);
    });
  });

  describe('buildFlatLayItems', () => {
    it('orders by zIndex and fills fallback transforms for legacy garments', () => {
      const garments = [
        { id: 1, name: 'Tee', category: GarmentCategory.TOPS },
        { id: 2, name: 'Jeans', category: GarmentCategory.BOTTOMS },
      ] as any[];

      const result = buildFlatLayItems({
        slots: [
          {
            category: GarmentCategory.TOPS,
            garmentId: 1,
            position: { x: 420, y: 310 },
            rotation: -5,
            scale: 1.1,
            zIndex: 30,
          },
          {
            category: GarmentCategory.BOTTOMS,
            garmentId: 2,
            position: { x: 450, y: 680 },
            rotation: 4,
            scale: 1,
            zIndex: 15,
          },
        ],
        garments: { getItems: () => garments },
      });

      expect(result.hasFlatLay).toBe(true);
      expect(result.items.map((i) => i.garment.id)).toEqual([2, 1]);
      expect(result.items[0].rotation).toBe(4);
      expect(result.items[1].scale).toBe(1.1);
    });

    it('assigns category-aware default positions when slots lack transforms', () => {
      const topDefault = getDefaultFlatLayTransform(GarmentCategory.TOPS, 0);
      const result = buildFlatLayItems({
        slots: [{ category: GarmentCategory.TOPS, garmentId: 1 }],
        garments: {
          getItems: () => [{ id: 1, name: 'Tee', category: GarmentCategory.TOPS } as any],
        },
      });

      expect(result.hasFlatLay).toBe(false);
      expect(result.items[0].position).toEqual(topDefault.position);
    });
  });
});
