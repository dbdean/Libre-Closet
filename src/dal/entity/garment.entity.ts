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
import { GarmentStatusHistory } from './garment-status-history.entity';
import { Outfit } from './outfit.entity';
import { ShareableId } from './shareableId.entity';
import { Tag } from './tag.entity';
import { User } from './user.entity';
import { GarmentColor } from '../../wardrobe/garment-color.enum';
import { ArchiveReason } from '../../wardrobe/archive-reason.enum';
import { RemovalReason } from '../../wardrobe/removal-reason.enum';

export { GarmentColor, ArchiveReason, RemovalReason };

@Entity()
export class Garment extends ShareableId {
  @PrimaryKey()
  public id!: number;

  @Property({ nullable: true })
  public name?: string;

  @Property()
  public category!: string;

  @Enum({ nullable: true })
  public color?: GarmentColor;

  @Property({ nullable: true })
  public brand?: string;

  @Property({ nullable: true })
  public size?: string;

  @Property({ type: Date, nullable: true })
  public dateAquired?: Date;

  @Property({ type: 'double', nullable: true })
  public cost?: number;

  @Property({ nullable: true })
  public notes?: string;

  @Property({ default: false })
  public archived = false;

  @Enum({ items: () => ArchiveReason, nullable: true })
  public archiveReason?: ArchiveReason;

  @Property({ type: Date, nullable: true })
  public archivedAt?: Date;

  @Property({ default: false })
  public removed = false;

  @Enum({ items: () => RemovalReason, nullable: true })
  public removalReason?: RemovalReason;

  @Property({ type: Date, nullable: true })
  public removedAt?: Date;

  @Property({ nullable: true, columnType: 'text' })
  public washingDetails?: string;

  @OneToOne({
    entity: () => File,
    nullable: true,
  })
  public photo?: Ref<File>;

  @ManyToOne({
    entity: () => User,
    deleteRule: 'cascade',
    ref: true,
    nullable: true,
  })
  public owner?: Ref<User>;

  @ManyToMany(() => Outfit, (outfit) => outfit.garments)
  public outfits = new Collection<Outfit>(this);

  @ManyToMany(() => Tag, (tag) => tag.garments, {
    owner: true,
    pivotTable: 'garment_tags',
  })
  public tags = new Collection<Tag>(this);

  @OneToMany(() => GarmentStatusHistory, (h) => h.garment)
  public statusHistory = new Collection<GarmentStatusHistory>(this);
}
