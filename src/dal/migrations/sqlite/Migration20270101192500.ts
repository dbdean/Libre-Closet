import { Migration } from '@mikro-orm/migrations';

export class Migration20270101192500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table \`garment\` add column \`cost\` real null;`);
  }
}
