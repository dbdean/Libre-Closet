import { GarmentColor } from '../garment-color.enum';

export type GarmentSort =
  | 'newest'
  | 'oldest'
  | 'name_asc'
  | 'name_desc'
  | 'brand_asc'
  | 'category'
  | 'acquired_desc'
  | 'acquired_asc'
  | 'most_worn'
  | 'least_worn'
  | 'last_worn_desc'
  | 'last_worn_asc';

export interface SearchGarmentDto {
  keyword?: string;
  category?: string;
  color?: GarmentColor;
  brand?: string;
  size?: string;
  archived?: string;
  sort?: GarmentSort;
}
