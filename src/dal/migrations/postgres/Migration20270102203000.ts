import { Migration } from '@mikro-orm/migrations';

export class Migration20270102203000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `update "outfit" set "removed" = false, "removal_reason" = null, "removed_at" = null where "removed" = true and "removal_reason" = 'garment_removed';`,
    );
    this.addSql(
      `update "outfit" set "archived" = false, "archive_reason" = null, "archived_at" = null where "archived" = true and "archive_reason" = 'garment_archived';`,
    );
  }
}
