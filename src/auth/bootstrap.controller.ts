import { Controller, Get } from '@nestjs/common';
import { CurrentActor } from '../common/actor.decorator.js';
import type { Actor } from './actor.js';
import { AuthService } from './auth.service.js';

@Controller()
export class BootstrapController {
  constructor(private readonly auth: AuthService) {}

  @Get('bootstrap')
  bootstrap(@CurrentActor() actor: Actor) {
    return this.auth.bootstrap(actor);
  }
}
