import {
  Collection,
  Entity,
  ManyToMany,
  ManyToOne,
  OneToOne,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { File } from './file.entity';
import { Garment } from './garment.entity';
import { ShareableId } from './shareableId.entity';
import { Tag } from './tag.entity';
import { User } from './user.entity';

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
}
