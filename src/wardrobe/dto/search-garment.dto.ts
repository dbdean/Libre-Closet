import { GarmentColor } from '../garment-color.enum';

export type GarmentSort =
  | 'acquired_desc'
  | 'acquired_asc'
  | 'most_worn'
  | 'least_worn'
  | 'last_worn_desc'
  | 'last_worn_asc'
  | 'name_asc'
  | 'name_desc'
  | 'brand_asc'
  | 'category'
  | 'cost_desc'
  | 'cost_asc'
  | 'cpw_desc'
  | 'cpw_asc';

export interface SearchGarmentDto {
  keyword?: string;
  category?: string;
  color?: GarmentColor;
  brand?: string;
  size?: string;
  archived?: string;
  sort?: GarmentSort;
}
