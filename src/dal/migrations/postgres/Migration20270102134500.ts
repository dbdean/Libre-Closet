import { Migration } from '@mikro-orm/migrations';

export class Migration20270102134500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table "garment" add column "archived_at" timestamptz null, add column "removed" boolean not null default false, add column "removal_reason" text null, add column "removed_at" timestamptz null;`,
    );
    this.addSql(
      `create table "garment_status_history" ("id" serial primary key, "garment_id" int not null, "action" text not null, "reason" varchar(255) null, "note" text null, "occurred_at" timestamptz not null, "created_at" timestamptz not null);`,
    );
    this.addSql(
      `create index "garment_status_history_garment_id_index" on "garment_status_history" ("garment_id");`,
    );
    this.addSql(
      `alter table "garment_status_history" add constraint "garment_status_history_garment_id_foreign" foreign key ("garment_id") references "garment" ("id") on update cascade on delete cascade;`,
    );
    this.addSql(
      `update "garment" set "removed" = true, "removal_reason" = "archive_reason", "archived" = false, "archive_reason" = null where "archived" = true and "archive_reason" in ('sold', 'given_away', 'disposed');`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "garment_status_history" cascade;`);
    this.addSql(
      `alter table "garment" drop column "archived_at", drop column "removed", drop column "removal_reason", drop column "removed_at";`,
    );
  }
}
