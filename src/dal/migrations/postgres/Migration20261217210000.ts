import { Migration } from '@mikro-orm/migrations';

export class Migration20261217210000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "garment" add column "archive_reason" text null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "garment" drop column "archive_reason";`);
  }
}
