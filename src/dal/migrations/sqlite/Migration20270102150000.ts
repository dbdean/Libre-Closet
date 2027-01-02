import { Migration } from '@mikro-orm/migrations';

export class Migration20270102150000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table \`outfit\` add column \`archived\` integer not null default false;`,
    );
    this.addSql(
      `alter table \`outfit\` add column \`archive_reason\` text null;`,
    );
    this.addSql(
      `alter table \`outfit\` add column \`archived_at\` datetime null;`,
    );
    this.addSql(
      `alter table \`outfit\` add column \`removed\` integer not null default false;`,
    );
    this.addSql(
      `alter table \`outfit\` add column \`removal_reason\` text null;`,
    );
    this.addSql(
      `alter table \`outfit\` add column \`removed_at\` datetime null;`,
    );
    this.addSql(
      `create table \`outfit_status_history\` (\`id\` integer not null primary key autoincrement, \`outfit_id\` integer not null, \`action\` text not null, \`reason\` text null, \`note\` text null, \`occurred_at\` datetime not null, \`created_at\` datetime not null, constraint \`outfit_status_history_outfit_id_foreign\` foreign key(\`outfit_id\`) references \`outfit\`(\`id\`) on delete cascade on update cascade);`,
    );
    this.addSql(
      `create index \`outfit_status_history_outfit_id_index\` on \`outfit_status_history\` (\`outfit_id\`);`,
    );
  }
}
