import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/public.decorator.js';

/**
 * Public liveness probe. No auth.
 * Returns flat; the global envelope interceptor wraps it in { data }.
 */
@Controller('health')
export class HealthController {
  @Get()
  @Public()
  health() {
    return { ok: true };
  }
}