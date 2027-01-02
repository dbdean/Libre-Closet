import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { I18nContext } from 'nestjs-i18n';
import { AppService } from './app.service';
import { ConfigService } from '@nestjs/config';

import { FastifyReply, FastifyRequest } from 'fastify';
import { LAST_ROUTE_COOKIE } from './last-route.util';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, ConfigService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('index', () => {
    it('should render index with translated pageTitle when not logged in', () => {
      const i18n = { t: (key: string) => key } as unknown as I18nContext;
      const request = { cookies: {} } as unknown as FastifyRequest;
      const reply = {
        locals: { appName: 'Libre Closet' },
        view: jest.fn(),
        redirect: jest.fn(),
      } as unknown as FastifyReply;

      appController.index(i18n, request, reply);

      expect(reply.redirect).not.toHaveBeenCalled();
      expect(reply.view).toHaveBeenCalledWith('index', {
        layout: 'layout',
        appName: 'Libre Closet',
        pageTitle: 'lang.PAGE_TITLE_HOME',
        ogTitle: 'lang.PAGE_TITLE_HOME',
      });
    });

    it('should redirect to /wardrobe when logged in without a saved last route', () => {
      const i18n = { t: (key: string) => key } as unknown as I18nContext;
      const request = { cookies: {} } as unknown as FastifyRequest;
      const reply = {
        locals: { user: { id: 1 } },
        view: jest.fn(),
        redirect: jest.fn(),
      } as unknown as FastifyReply;

      appController.index(i18n, request, reply);

      expect(reply.redirect).toHaveBeenCalledWith('/wardrobe', 302);
      expect(reply.view).not.toHaveBeenCalled();
    });

    it('should redirect to the saved last route when logged in with a valid lc_last_route cookie', () => {
      const i18n = { t: (key: string) => key } as unknown as I18nContext;
      const request = {
        cookies: { [LAST_ROUTE_COOKIE]: '/outfits?sort=most_worn' },
      } as unknown as FastifyRequest;
      const reply = {
        locals: { user: { id: 1 } },
        view: jest.fn(),
        redirect: jest.fn(),
      } as unknown as FastifyReply;

      appController.index(i18n, request, reply);

      expect(reply.redirect).toHaveBeenCalledWith(
        '/outfits?sort=most_worn',
        302,
      );
      expect(reply.view).not.toHaveBeenCalled();
    });
  });
});
