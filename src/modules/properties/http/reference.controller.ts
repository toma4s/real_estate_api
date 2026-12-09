import { Controller, Get } from '@nestjs/common';
import { Roles } from '../../../common/auth/decorators.js';
import { PropertiesService } from '../services/properties.service.js';

/** Read-only reference data. Any signed-in role may call these routes. */
@Controller('reference')
export class ReferenceController {
  constructor(private readonly properties: PropertiesService) {}

  @Get('cities')
  @Roles('OWNER', 'AGENT', 'ADMIN', 'TENANT', 'VENDOR')
  cities() {
    return this.properties.listCities();
  }
}
