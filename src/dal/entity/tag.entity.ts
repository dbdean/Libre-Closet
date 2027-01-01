import {
  Collection,
  Entity,
  Index,
  ManyToMany,
  ManyToOne,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { Garment } from './garment.entity';
import { Outfit } from './outfit.entity';
import { User } from './user.entity';

@Entity()
@Index({ properties: ['owner', 'namespace', 'value'] })
export class Tag {
  @PrimaryKey()
  public id!: number;

  @Property({ nullable: true })
  public namespace?: string;

  @Property()
  public value!: string;

  @ManyToOne({
    entity: () => User,
    deleteRule: 'cascade',
    ref: true,
    nullable: true,
  })
  public owner?: Ref<User>;

  @ManyToMany(() => Garment, (garment) => garment.tags)
  public garments = new Collection<Garment>(this);

  @ManyToMany(() => Outfit, (outfit) => outfit.tags)
  public outfits = new Collection<Outfit>(this);
}
