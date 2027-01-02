import {
  Entity,
  Enum,
  ManyToOne,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { Garment } from './garment.entity';

export enum GarmentStatusAction {
  ARCHIVED = 'archived',
  UNARCHIVED = 'unarchived',
  REMOVED = 'removed',
  RESTORED = 'restored',
}

@Entity()
export class GarmentStatusHistory {
  @PrimaryKey()
  public id!: number;

  @ManyToOne({
    entity: () => Garment,
    deleteRule: 'cascade',
    ref: true,
  })
  public garment!: Ref<Garment>;

  @Enum({ items: () => GarmentStatusAction })
  public action!: GarmentStatusAction;

  @Property({ nullable: true })
  public reason?: string;

  @Property({ nullable: true, columnType: 'text' })
  public note?: string;

  @Property({ type: Date })
  public occurredAt!: Date;

  @Property({ type: Date, onCreate: () => new Date() })
  public createdAt: Date = new Date();
}
