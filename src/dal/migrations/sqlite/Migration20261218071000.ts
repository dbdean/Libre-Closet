import { Migration } from '@mikro-orm/migrations';

export class Migration20261218071000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table \`outfit\` add column \`selfie_id\` integer null references \`file\`(\`id\`) on delete set null;`,
    );
    this.addSql(
      `create unique index \`outfit_selfie_id_unique\` on \`outfit\` (\`selfie_id\`);`,
    );
  }
}
