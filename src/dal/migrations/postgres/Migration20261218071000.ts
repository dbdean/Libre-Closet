import { Migration } from '@mikro-orm/migrations';

export class Migration20261218071000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "outfit" add column "selfie_id" int null;`);
    this.addSql(
      `alter table "outfit" add constraint "outfit_selfie_id_unique" unique ("selfie_id");`,
    );
    this.addSql(
      `alter table "outfit" add constraint "outfit_selfie_id_foreign" foreign key ("selfie_id") references "file" ("id") on update cascade on delete set null;`,
    );
  }
}
