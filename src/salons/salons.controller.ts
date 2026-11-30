import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { Roles } from '../common/roles.decorator.js';
import { CreateSalonDto } from './create-salon.dto.js';
import { UpdateSalonDto } from './update-salon.dto.js';
import { SalonsService } from './salons.service.js';

@Controller('salons')
export class SalonsController {
  constructor(private readonly salons: SalonsService) {}

  @Post()
  @Roles('admin')
  @HttpCode(HttpStatus.CREATED)
  create(@Body() input: CreateSalonDto) {
    return this.salons.create(input);
  }

  @Patch(':id')
  @Roles('admin')
  update(@Param('id') id: string, @Body() input: UpdateSalonDto) {
    return this.salons.update(id, input);
  }

  /** "Delete" archives the salon (scope.md §6.2): it disappears, its records stay. */
  @Delete(':id')
  @Roles('admin')
  archive(@Param('id') id: string) {
    return this.salons.archive(id);
  }
}
