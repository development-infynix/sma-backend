import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const ID = /^[\w-]{1,64}$/;
/** A batch or a selection is sent 100 at a time (§2.6). */
export const BATCH_SIZE = 100;

/** GET /clients (§2.6). */
export class ListClientsDto {
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Search for at most 100 characters.' })
  q?: string;

  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  page?: number;

  @IsOptional()
  @Matches(ID, { message: 'importId must be an import id.' })
  importId?: string;
}

export class PageDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}

/**
 * POST /clients and PATCH /clients/:id. Shapes only: the service cleans each value (§2.2), so a
 * message names the problem in words rather than a field path.
 */
export class UpdateClientDto {
  @IsOptional()
  @IsString()
  @MaxLength(300, { message: 'The name can be at most 200 characters.' })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400, { message: 'The email can be at most 320 characters.' })
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'The phone number can be at most 40 characters.' })
  phone?: string;

  @IsOptional()
  @IsObject({ message: 'Custom fields must be a list of names and values.' })
  customFields?: Record<string, unknown>;
}

export class CreateClientDto extends UpdateClientDto {
  @IsString({ message: 'Enter the client’s name.' })
  @MaxLength(300, { message: 'The name can be at most 200 characters.' })
  declare name: string;
}

/** POST /clients/delete: a selection, 100 ids at a time. */
export class DeleteClientsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one client.' })
  @ArrayMaxSize(BATCH_SIZE, { message: `Delete at most ${BATCH_SIZE} clients at a time.` })
  @Matches(ID, { each: true, message: 'ids must be client ids.' })
  ids!: string[];
}

/** POST /clients/payment-count: a selection, up to 1,000 ids (S15). */
export class PaymentCountDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Choose at least one client.' })
  @ArrayMaxSize(1000, { message: 'Count at most 1,000 clients at a time.' })
  @Matches(ID, { each: true, message: 'ids must be client ids.' })
  ids!: string[];
}

/** POST /client-imports. */
export class CreateImportDto {
  @IsString()
  @MaxLength(120, { message: 'The import name can be at most 120 characters.' })
  name!: string;

  @IsString()
  @MaxLength(255, { message: 'The file name can be at most 255 characters.' })
  fileName!: string;

  @IsInt()
  @Min(0)
  @Max(500, { message: 'Import at most 500 rows at a time.' })
  rowCount!: number;
}

/** One spreadsheet row. Loose on purpose: a bad row is skipped and counted, not a 400 (§2.4). */
export class ImportRowDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  phone?: string;

  @IsOptional()
  @IsObject()
  customFields?: Record<string, unknown>;
}

/** POST /client-imports/:id/batches. */
export class ImportBatchDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Send at least one row.' })
  @ArrayMaxSize(BATCH_SIZE, { message: `Send at most ${BATCH_SIZE} rows at a time.` })
  @ValidateNested({ each: true })
  @Type(() => ImportRowDto)
  rows!: ImportRowDto[];
}
