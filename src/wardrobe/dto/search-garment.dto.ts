import { GarmentColor } from '../garment-color.enum';

export interface SearchGarmentDto {
  keyword?: string;
  category?: string | string[];
  color?: GarmentColor | string | string[];
  brand?: string;
  size?: string | string[];
  archived?: string;
}
