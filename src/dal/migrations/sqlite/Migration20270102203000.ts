import { Migration } from '@mikro-orm/migrations';

export class Migration20270102203000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `update \`outfit\` set \`removed\` = 0, \`removal_reason\` = null, \`removed_at\` = null where \`removed\` = 1 and \`removal_reason\` = 'garment_removed';`,
    );
    this.addSql(
      `update \`outfit\` set \`archived\` = 0, \`archive_reason\` = null, \`archived_at\` = null where \`archived\` = 1 and \`archive_reason\` = 'garment_archived';`,
    );
  }
}
