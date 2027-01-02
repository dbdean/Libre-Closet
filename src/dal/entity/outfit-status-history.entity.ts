import {
  Entity,
  Enum,
  ManyToOne,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { Outfit } from './outfit.entity';

export enum OutfitStatusAction {
  ARCHIVED = 'archived',
  UNARCHIVED = 'unarchived',
  REMOVED = 'removed',
  RESTORED = 'restored',
}

@Entity()
export class OutfitStatusHistory {
  @PrimaryKey()
  public id!: number;

  @ManyToOne({
    entity: () => Outfit,
    deleteRule: 'cascade',
    ref: true,
  })
  public outfit!: Ref<Outfit>;

  @Enum({ items: () => OutfitStatusAction })
  public action!: OutfitStatusAction;

  @Property({ nullable: true })
  public reason?: string;

  @Property({ nullable: true, columnType: 'text' })
  public note?: string;

  @Property({ type: Date })
  public occurredAt!: Date;

  @Property({ type: Date, onCreate: () => new Date() })
  public createdAt: Date = new Date();
}
