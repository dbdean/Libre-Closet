import { Migration } from '@mikro-orm/migrations';

export class Migration20261217213000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create table \`tag\` (\`id\` integer not null primary key autoincrement, \`namespace\` text null, \`value\` text not null, \`owner_id\` integer null, constraint \`tag_owner_id_foreign\` foreign key (\`owner_id\`) references \`user\` (\`id\`) on delete cascade);`,
    );
    this.addSql(
      `create index \`tag_owner_id_namespace_value_index\` on \`tag\` (\`owner_id\`, \`namespace\`, \`value\`);`,
    );
    this.addSql(
      `create table \`garment_tags\` (\`garment_id\` integer not null, \`tag_id\` integer not null, constraint \`garment_tags_garment_id_foreign\` foreign key (\`garment_id\`) references \`garment\` (\`id\`) on delete cascade, constraint \`garment_tags_tag_id_foreign\` foreign key (\`tag_id\`) references \`tag\` (\`id\`) on delete cascade, primary key (\`garment_id\`, \`tag_id\`));`,
    );
  }
}
