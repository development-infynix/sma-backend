import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimAll = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item.trim() : item)) : value;

export class ListNameDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter a name for the checklist.' })
  @MaxLength(80, { message: 'Checklist names are at most 80 characters.' })
  name!: string;
}

export class CreateListDto extends ListNameDto {
  @Transform(trimAll)
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one item.' })
  @ArrayMaxSize(50, { message: 'A checklist has at most 50 items.' })
  @IsString({ each: true })
  @MinLength(1, { each: true, message: 'Items cannot be empty.' })
  @MaxLength(200, { each: true, message: 'Items are at most 200 characters.' })
  items!: string[];
}

export class ItemTextDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter the item.' })
  @MaxLength(200, { message: 'Items are at most 200 characters.' })
  text!: string;
}

/** The whole order, every id once. */
export class OrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  ids!: string[];
}

export class TickDto {
  @IsBoolean({ message: 'checked must be true or false.' })
  checked!: boolean;
}

export class TickItemDto {
  @IsString()
  @MinLength(1)
  id!: string;

  @IsBoolean({ message: 'checked must be true or false.' })
  checked!: boolean;
}

/** POST /records/:salonId/:date/lists/:listId/submit: the list's ticks, saved before submitting. */
export class SubmitListDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique((item: TickItemDto) => item.id, { message: 'Each item can be sent once.' })
  @ValidateNested({ each: true })
  @Type(() => TickItemDto)
  items: TickItemDto[] = [];
}

/** PATCH /records/:salonId/:date/items: several ticks saved together (one list's Save). */
export class TickManyDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Send at least one item.' })
  @ArrayMaxSize(100)
  @ArrayUnique((item: TickItemDto) => item.id, { message: 'Each item can be sent once.' })
  @ValidateNested({ each: true })
  @Type(() => TickItemDto)
  items!: TickItemDto[];
}
