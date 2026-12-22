import { Migration } from '@mikro-orm/migrations';

export class Migration20261222154500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table \`outfit_tags\` (\`outfit_id\` integer not null, \`tag_id\` integer not null, constraint \`outfit_tags_outfit_id_foreign\` foreign key (\`outfit_id\`) references \`outfit\` (\`id\`) on delete cascade, constraint \`outfit_tags_tag_id_foreign\` foreign key (\`tag_id\`) references \`tag\` (\`id\`) on delete cascade, primary key (\`outfit_id\`, \`tag_id\`));`,
    );
  }
}
