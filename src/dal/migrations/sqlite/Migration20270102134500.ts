import { Migration } from '@mikro-orm/migrations';

export class Migration20270102134500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table \`garment\` add column \`archived_at\` datetime null;`,
    );
    this.addSql(
      `alter table \`garment\` add column \`removed\` integer not null default false;`,
    );
    this.addSql(
      `alter table \`garment\` add column \`removal_reason\` text null;`,
    );
    this.addSql(
      `alter table \`garment\` add column \`removed_at\` datetime null;`,
    );
    this.addSql(
      `create table \`garment_status_history\` (\`id\` integer not null primary key autoincrement, \`garment_id\` integer not null, \`action\` text not null, \`reason\` text null, \`note\` text null, \`occurred_at\` datetime not null, \`created_at\` datetime not null, constraint \`garment_status_history_garment_id_foreign\` foreign key(\`garment_id\`) references \`garment\`(\`id\`) on delete cascade on update cascade);`,
    );
    this.addSql(
      `create index \`garment_status_history_garment_id_index\` on \`garment_status_history\` (\`garment_id\`);`,
    );
    this.addSql(
      `update \`garment\` set \`removed\` = 1, \`removal_reason\` = \`archive_reason\`, \`archived\` = 0, \`archive_reason\` = null where \`archived\` = 1 and \`archive_reason\` in ('sold', 'given_away', 'disposed');`,
    );
  }
}
