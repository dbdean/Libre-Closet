import { EntityRepository } from '@mikro-orm/core';
import { InjectRepository } from '@mikro-orm/nestjs';
import {
  Controller,
  Get,
  Header,
  Logger,
  Param,
  Post,
  Render,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard } from '../../auth/auth.guard';
import { Payload } from '../../auth/dto/payload.dto';
import { User } from '../../auth/user.decorator';
import { User as UserEntity } from '../../dal/entity/user.entity';
import { FileService } from '../file-service.abstract';
import { ConditionalAuthGuard } from '../../auth/conditional-auth.guard';

@Controller('file')
export class FileController {
  private logger = new Logger(FileController.name);

  constructor(
    private readonly fileService: FileService,
    @InjectRepository(UserEntity)
    private readonly userRepository: EntityRepository<UserEntity>,
  ) {}

  @UseGuards(ConditionalAuthGuard)
  @Get('files')
  @Render('files')
  async getFiles(@User() payload: Payload) {
    const user = await this.userRepository.findOne(
      { id: payload.userId },
      { populate: ['fileUploads'] },
    );
    return {
      files: user?.fileUploads,
    };
  }

  @UseGuards(AuthGuard)
  @Post('upload')
  @Render('files')
  async uploadFile(@User() payload: Payload, @Req() req: FastifyRequest) {
    const data = await req.file();
    await this.fileService.storeImageFromFileUpload(data, payload.userId);
    const user = await this.userRepository.findOne(
      { id: payload.userId },
      { populate: ['fileUploads'] },
    );
    return {
      files: user?.fileUploads,
    };
  }

  @SkipThrottle()
  @Get(':fileName')
  @Header('Cache-Control', 'public, max-age=31536000, immutable') // public for CDN, max-age= 1 year for immutable content
  async getFile(@Param('fileName') fileName: string) {
    return this.fileService.get(fileName);
  }

  @SkipThrottle()
  @Get('watermark/:shareableId')
  @Header('Cache-Control', 'public, max-age=86400') // public for CDN, max-age= 24hrs in seconds
  @Header('content-type', 'image/jpeg')
  async watermark(@Param('shareableId') shareableId: string) {
    const fileStream = await this.fileService.getByShareableId(shareableId);
    return this.fileService.watermarkImage(fileStream);
  }

  @SkipThrottle()
  @Get('nobg/:fileName')
  @Header('content-type', 'image/webp')
  async nobg(@Param('fileName') fileName: string, @Res() reply: FastifyReply) {
    const stream = await this.fileService.getNobgVariant(fileName);
    return this.sendNobgStream(stream, `/file/${fileName}`, reply);
  }

  @SkipThrottle()
  @Get('nobg-full/:fileName')
  @Header('content-type', 'image/webp')
  async nobgFull(
    @Param('fileName') fileName: string,
    @Res() reply: FastifyReply,
  ) {
    const stream = await this.fileService.getNobgFullVariant(fileName);
    return this.sendNobgStream(stream, `/file/nobg/${fileName}`, reply);
  }

  @Get('crop/:fileName')
  @Header('content-type', 'application/json')
  async getCrop(
    @Param('fileName') fileName: string,
    @Res() reply: FastifyReply,
  ) {
    const stream = await this.fileService.getCropVariant(fileName);
    reply.header('Cache-Control', 'no-store');
    if (!stream) {
      return reply.send(null);
    }
    return reply.send(stream);
  }

  private sendNobgStream(
    stream: NodeJS.ReadableStream | null,
    fallbackUrl: string,
    reply: FastifyReply,
  ) {
    if (!stream) {
      return reply
        .header('Cache-Control', 'private, max-age=3600, stale-while-revalidate=604800')
        .redirect(fallbackUrl, 302);
    }
    reply.header('Cache-Control', 'private, max-age=3600, stale-while-revalidate=604800');
    // Log stream errors, but don't try to re-send if headers are already in flight
    stream.on('error', (err) => {
      this.logger.error(err);
      if (!reply.sent) {
        reply.code(500).send({ message: 'Internal server error' });
      }
    });
    return reply.send(stream);
  }
}
