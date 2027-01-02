import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Module } from '@nestjs/common';
import { Garment } from '../dal/entity/garment.entity';
import { GarmentStatusHistory } from '../dal/entity/garment-status-history.entity';
import { Outfit } from '../dal/entity/outfit.entity';
import { OutfitStatusHistory } from '../dal/entity/outfit-status-history.entity';
import { OutfitCalendar } from '../dal/entity/outfit-calendar.entity';
import { Tag } from '../dal/entity/tag.entity';
import { User } from '../dal/entity/user.entity';
import { FileModule } from '../file/file.module';
import { AuthModule } from '../auth/auth.module';
import { WardrobeShareModule } from '../wardrobe-share/wardrobe-share.module';
import { GarmentService } from './garment.service';
import { OutfitService } from './outfit.service';
import { CalendarService } from './calendar.service';
import { CalendarController } from './calendar.controller';
import { WardrobeController } from './wardrobe.controller';
import { OutfitController } from './outfit.controller';
import { WeatherModule } from '../weather/weather.module';

@Module({
  imports: [
    AuthModule,
    FileModule,
    WardrobeShareModule,
    MikroOrmModule.forFeature([
      Garment,
      GarmentStatusHistory,
      Outfit,
      OutfitStatusHistory,
      OutfitCalendar,
      User,
      Tag,
    ]),    WeatherModule,
  ],
  controllers: [WardrobeController, OutfitController, CalendarController],
  providers: [GarmentService, OutfitService, CalendarService],
  exports: [GarmentService, OutfitService, CalendarService],
})
export class WardrobeModule {}
