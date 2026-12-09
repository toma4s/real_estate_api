import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { configureApp } from './common/http/configure-app.js';
import { appConfig, AppConfigType } from './config/app.config.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });
  const config = app.get<AppConfigType>(appConfig.KEY);
  configureApp(app, config);
  app.enableShutdownHooks();
  await app.listen(config.port);
}
await bootstrap();
