import { Migration } from '@mikro-orm/migrations';

export class Migration20261222154500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table "outfit_tags" ("outfit_id" int not null, "tag_id" int not null, constraint "outfit_tags_pkey" primary key ("outfit_id", "tag_id"));`,
    );
    this.addSql(
      `alter table "outfit_tags" add constraint "outfit_tags_outfit_id_foreign" foreign key ("outfit_id") references "outfit" ("id") on update cascade on delete cascade;`,
    );
    this.addSql(
      `alter table "outfit_tags" add constraint "outfit_tags_tag_id_foreign" foreign key ("tag_id") references "tag" ("id") on update cascade on delete cascade;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "outfit_tags" cascade;`);
  }
}
