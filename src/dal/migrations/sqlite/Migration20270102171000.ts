import { Migration } from '@mikro-orm/migrations';

export class Migration20270102171000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `update \`outfit\` set \`removed\` = 1, \`removal_reason\` = 'garment_removed' where \`removed\` = 0 and exists (select 1 from \`outfit_garments\` og join \`garment\` g on g.\`id\` = og.\`garment_id\` where og.\`outfit_id\` = \`outfit\`.\`id\` and g.\`removed\` = 1);`,
    );
    this.addSql(
      `update \`outfit\` set \`archived\` = 1, \`archive_reason\` = 'garment_archived' where \`removed\` = 0 and \`archived\` = 0 and exists (select 1 from \`outfit_garments\` og join \`garment\` g on g.\`id\` = og.\`garment_id\` where og.\`outfit_id\` = \`outfit\`.\`id\` and g.\`archived\` = 1);`,
    );
  }
}
