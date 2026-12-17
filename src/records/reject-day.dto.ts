import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { MAX_PHOTOS } from './records.service.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Rejecting a salon day: why, and up to five photos uploaded first (`POST /records/files`). */
export class RejectDayDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Say why the checklist is rejected.' })
  @MaxLength(1000, { message: 'The note is at most 1000 characters.' })
  note!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PHOTOS, { message: `Add at most ${MAX_PHOTOS} photos.` })
  @ArrayUnique()
  @IsString({ each: true })
  photos?: string[];
}
