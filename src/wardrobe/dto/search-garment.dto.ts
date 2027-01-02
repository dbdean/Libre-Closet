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
  category?: string | string[];
  color?: GarmentColor | string | string[];
  brand?: string;
  size?: string | string[];
  archived?: string;
  archiveReason?: string;
  sort?: GarmentSort;
  tag?: string | string[];
  removed?: string;
  removalReason?: string;
}
