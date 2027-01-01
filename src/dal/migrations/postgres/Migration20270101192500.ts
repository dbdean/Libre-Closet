import { Migration } from '@mikro-orm/migrations';

export class Migration20270101192500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "garment" add column "cost" double precision null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "garment" drop column "cost";`);
  }
}
