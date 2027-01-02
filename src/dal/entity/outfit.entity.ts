import {
  Collection,
  Entity,
  Enum,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { File } from './file.entity';
import { Garment } from './garment.entity';
import { OutfitStatusHistory } from './outfit-status-history.entity';
import { ShareableId } from './shareableId.entity';
import { Tag } from './tag.entity';
import { User } from './user.entity';
import { OutfitArchiveReason } from '../../wardrobe/outfit-archive-reason.enum';
import { OutfitRemovalReason } from '../../wardrobe/outfit-removal-reason.enum';

export { OutfitArchiveReason, OutfitRemovalReason };

export interface OutfitSlotPosition {
  x: number;
  y: number;
}

export interface OutfitSlot {
  category: string;
  garmentId: number | null;
  position?: OutfitSlotPosition;
  rotation?: number;
  scale?: number;
  zIndex?: number;
}

@Entity()
export class Outfit extends ShareableId {
  @PrimaryKey()
  public id!: number;

  @Property({ nullable: true })
  public name?: string;

  @Property({ nullable: true })
  public notes?: string;

  @Property({ type: 'json', nullable: true })
  public slots?: OutfitSlot[];

  @Property({ default: false })
  public archived = false;

  @Enum({ items: () => OutfitArchiveReason, nullable: true })
  public archiveReason?: OutfitArchiveReason;

  @Property({ type: Date, nullable: true })
  public archivedAt?: Date;

  @Property({ default: false })
  public removed = false;

  @Enum({ items: () => OutfitRemovalReason, nullable: true })
  public removalReason?: OutfitRemovalReason;

  @Property({ type: Date, nullable: true })
  public removedAt?: Date;

  @ManyToMany(() => Garment, (garment) => garment.outfits, { owner: true })
  public garments = new Collection<Garment>(this);

  @OneToOne({
    entity: () => File,
    nullable: true,
  })
  public selfie?: Ref<File>;

  @ManyToMany(() => Tag, (tag) => tag.outfits, { owner: true })
  public tags = new Collection<Tag>(this);

  @ManyToOne({
    entity: () => User,
    deleteRule: 'cascade',
    ref: true,
    nullable: true,
  })
  public owner?: Ref<User>;

  @OneToMany(() => OutfitStatusHistory, (h) => h.outfit)
  public statusHistory = new Collection<OutfitStatusHistory>(this);
}
