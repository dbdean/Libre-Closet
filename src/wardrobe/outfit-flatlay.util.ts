import { Garment } from '../dal/entity/garment.entity';
import { OutfitSlot } from '../dal/entity/outfit.entity';
import { GarmentCategory } from './garment-category.enum';

export interface FlatLayTransform {
  position: { x: number; y: number };
  rotation: number;
  scale: number;
  zIndex: number;
}

export interface FlatLayRenderItem extends FlatLayTransform {
  slotIndex: number;
  category: string;
  garment: Garment;
}

const CATEGORY_DEFAULT_TRANSFORMS: Record<string, FlatLayTransform> = {
  [GarmentCategory.TOPS]: {
    position: { x: 420, y: 310 },
    rotation: 0,
    scale: 1.05,
    zIndex: 20,
  },
  [GarmentCategory.OUTERWEAR]: {
    position: { x: 640, y: 330 },
    rotation: 0,
    scale: 1.05,
    zIndex: 30,
  },
  [GarmentCategory.DRESSES]: {
    position: { x: 450, y: 450 },
    rotation: 0,
    scale: 1.15,
    zIndex: 20,
  },
  [GarmentCategory.BOTTOMS]: {
    position: { x: 440, y: 670 },
    rotation: 0,
    scale: 1.05,
    zIndex: 15,
  },
  [GarmentCategory.FOOTWEAR]: {
    position: { x: 700, y: 760 },
    rotation: 0,
    scale: 0.78,
    zIndex: 25,
  },
  [GarmentCategory.BAGS]: {
    position: { x: 730, y: 540 },
    rotation: 0,
    scale: 0.82,
    zIndex: 35,
  },
  [GarmentCategory.ACCESSORIES]: {
    position: { x: 240, y: 260 },
    rotation: 0,
    scale: 0.68,
    zIndex: 40,
  },
  [GarmentCategory.OTHER]: {
    position: { x: 500, y: 500 },
    rotation: 0,
    scale: 0.95,
    zIndex: 20,
  },
};

export function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getDefaultFlatLayTransform(
  category: string,
  collisionOffset = 0,
): FlatLayTransform {
  const base =
    CATEGORY_DEFAULT_TRANSFORMS[category] ??
    CATEGORY_DEFAULT_TRANSFORMS[GarmentCategory.OTHER];
  const step = collisionOffset % 4;
  const dx = step === 0 ? 0 : (step % 2 === 1 ? 1 : -1) * 55 * Math.ceil(step / 2);
  const dy = step === 0 ? 0 : 40 * step;
  return {
    position: {
      x: clampNumber(base.position.x + dx, 80, 920, 500),
      y: clampNumber(base.position.y + dy, 80, 920, 500),
    },
    rotation: base.rotation,
    scale: base.scale,
    zIndex: base.zIndex + collisionOffset,
  };
}

export function hasFlatLayPositions(slots?: OutfitSlot[] | null): boolean {
  if (!slots?.length) return false;
  return slots.some(
    (s) =>
      s.garmentId != null &&
      s.position != null &&
      Number.isFinite(s.position.x) &&
      Number.isFinite(s.position.y),
  );
}

export function sanitizeOutfitSlot(raw: unknown): OutfitSlot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const category =
    typeof obj.category === 'string' && obj.category.trim()
      ? obj.category.trim()
      : GarmentCategory.OTHER;
  const garmentIdNum =
    obj.garmentId === null || obj.garmentId === undefined || obj.garmentId === ''
      ? null
      : Number(obj.garmentId);
  const garmentId =
    garmentIdNum !== null && Number.isInteger(garmentIdNum) && garmentIdNum > 0
      ? garmentIdNum
      : null;

  const slot: OutfitSlot = { category, garmentId };

  if (obj.position && typeof obj.position === 'object') {
    const pos = obj.position as Record<string, unknown>;
    if (
      Number.isFinite(Number(pos.x)) &&
      Number.isFinite(Number(pos.y))
    ) {
      slot.position = {
        x: Math.round(clampNumber(pos.x, 0, 1000, 500)),
        y: Math.round(clampNumber(pos.y, 0, 1000, 500)),
      };
    }
  }
  if (obj.rotation !== undefined && Number.isFinite(Number(obj.rotation))) {
    slot.rotation = Math.round(clampNumber(obj.rotation, -360, 360, 0));
  }
  if (obj.scale !== undefined && Number.isFinite(Number(obj.scale))) {
    slot.scale = Math.round(clampNumber(obj.scale, 0.25, 2.5, 1) * 100) / 100;
  }
  if (obj.zIndex !== undefined && Number.isFinite(Number(obj.zIndex))) {
    slot.zIndex = Math.round(clampNumber(obj.zIndex, 1, 999, 20));
  }
  return slot;
}

export function buildFlatLayItems(outfit: {
  slots?: OutfitSlot[] | null;
  garments: { getItems(): Garment[] };
}): { hasFlatLay: boolean; items: FlatLayRenderItem[] } {
  const garments = outfit.garments.getItems();
  const byId = new Map(garments.map((g) => [g.id, g]));
  const slots = outfit.slots ?? [];
  const hasFlatLay = hasFlatLayPositions(slots);
  const items: FlatLayRenderItem[] = [];
  const seen = new Set<number>();
  const categoryCounts = new Map<string, number>();

  const pushItem = (
    garment: Garment,
    category: string,
    slotIndex: number,
    slot?: OutfitSlot,
  ) => {
    const count = categoryCounts.get(category) ?? 0;
    categoryCounts.set(category, count + 1);
    const fallback = getDefaultFlatLayTransform(category, count);
    items.push({
      slotIndex,
      category,
      garment,
      position: {
        x: clampNumber(slot?.position?.x, 0, 1000, fallback.position.x),
        y: clampNumber(slot?.position?.y, 0, 1000, fallback.position.y),
      },
      rotation: clampNumber(slot?.rotation, -360, 360, fallback.rotation),
      scale: clampNumber(slot?.scale, 0.25, 2.5, fallback.scale),
      zIndex: clampNumber(slot?.zIndex, 1, 999, fallback.zIndex),
    });
  };

  slots.forEach((slot, idx) => {
    if (slot.garmentId == null || seen.has(slot.garmentId)) return;
    const garment = byId.get(slot.garmentId);
    if (!garment) return;
    seen.add(garment.id);
    pushItem(garment, slot.category || garment.category, idx, slot);
  });

  for (const garment of garments) {
    if (seen.has(garment.id)) continue;
    seen.add(garment.id);
    pushItem(garment, garment.category, items.length);
  }

  items.sort((a, b) => a.zIndex - b.zIndex || a.slotIndex - b.slotIndex);
  return { hasFlatLay, items };
}
