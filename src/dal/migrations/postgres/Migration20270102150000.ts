import { Migration } from '@mikro-orm/migrations';

export class Migration20270102150000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "outfit" add column "archived" boolean not null default false, add column "archive_reason" text null, add column "archived_at" timestamptz null, add column "removed" boolean not null default false, add column "removal_reason" text null, add column "removed_at" timestamptz null;`,
    );
    this.addSql(
      `create table "outfit_status_history" ("id" serial primary key, "outfit_id" int not null, "action" text not null, "reason" varchar(255) null, "note" text null, "occurred_at" timestamptz not null, "created_at" timestamptz not null);`,
    );
    this.addSql(
      `create index "outfit_status_history_outfit_id_index" on "outfit_status_history" ("outfit_id");`,
    );
    this.addSql(
      `alter table "outfit_status_history" add constraint "outfit_status_history_outfit_id_foreign" foreign key ("outfit_id") references "outfit" ("id") on update cascade on delete cascade;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "outfit_status_history" cascade;`);
    this.addSql(
      `alter table "outfit" drop column "archived", drop column "archive_reason", drop column "archived_at", drop column "removed", drop column "removal_reason", drop column "removed_at";`,
    );
  }
}
