import { Migration } from '@mikro-orm/migrations';

export class Migration20270102171000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `update "outfit" set "removed" = true, "removal_reason" = 'garment_removed' where "removed" = false and exists (select 1 from "outfit_garments" og join "garment" g on g."id" = og."garment_id" where og."outfit_id" = "outfit"."id" and g."removed" = true);`,
    );
    this.addSql(
      `update "outfit" set "archived" = true, "archive_reason" = 'garment_archived' where "removed" = false and "archived" = false and exists (select 1 from "outfit_garments" og join "garment" g on g."id" = og."garment_id" where og."outfit_id" = "outfit"."id" and g."archived" = true);`,
    );
  }
}
