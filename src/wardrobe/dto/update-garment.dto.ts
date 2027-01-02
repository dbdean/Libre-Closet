import { MultipartFile } from '@fastify/multipart';
import { GarmentColor } from '../garment-color.enum';

export interface UpdateGarmentDto {
  name?: string;
  category?: string;
  brand?: string;
  color?: GarmentColor;
  size?: string;
  notes?: string;
  washingDetails?: string;
  dateAquired?: string;
  cost?: number | string;
  archiveReason?: string;
  tags?: string | string[];
  archivedAt?: string;
  removalReason?: string;
  removedAt?: string;  files?: AsyncIterableIterator<MultipartFile>;
  crop?: { x: number; y: number; size: number };
}
