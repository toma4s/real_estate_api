import { Controller, Get } from '@nestjs/common';
import { Public } from './common/auth/decorators.js';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  /** Liveness probe. Public by design: the global guard requires a token everywhere else. */
  @Public()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
