import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsString,
  MaxLength,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ListNameDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter a name for the checklist.' })
  @MaxLength(80, { message: 'Checklist names are at most 80 characters.' })
  name!: string;
}

/** An item as the New checklist drawer sends it: its text, and its points (null or left out: none). */
export class CreateItemDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Items cannot be empty.' })
  @MaxLength(200, { message: 'Items are at most 200 characters.' })
  text!: string;

  @IsOptional()
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1. Leave it empty for no points.' })
  @Max(1000, { message: 'Points are at most 1000.' })
  points?: number | null;
}

export class CreateListDto extends ListNameDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one item.' })
  @ArrayMaxSize(50, { message: 'A checklist has at most 50 items.' })
  @ValidateNested({ each: true })
  @Type(() => CreateItemDto)
  items!: CreateItemDto[];
}

/** An item's points; null takes them off. */
export class ItemPointsDto {
  @ValidateIf((input: ItemPointsDto) => input.points !== null)
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1. Leave it empty for no points.' })
  @Max(1000, { message: 'Points are at most 1000.' })
  points!: number | null;
}

export class ItemTextDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter the item.' })
  @MaxLength(200, { message: 'Items are at most 200 characters.' })
  text!: string;
}

/** An item as it should be: no id, a new one. */
export class SavedItemDto extends ItemTextDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsOptional()
  @IsInt({ message: 'Points are a whole number.' })
  @Min(1, { message: 'Points are at least 1. Leave it empty for no points.' })
  @Max(1000, { message: 'Points are at most 1000.' })
  points?: number | null;
}

/** PUT /checklists: one checklist as it should be (no id: a new one), and the ids of the items taken out. */
export class SaveListDto extends ListNameDto {
  @IsOptional()
  @IsString()
  id?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'A checklist needs at least one item.' })
  @ArrayMaxSize(50, { message: 'A checklist has at most 50 items.' })
  @ValidateNested({ each: true })
  @Type(() => SavedItemDto)
  items!: SavedItemDto[];

  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  removed!: string[];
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

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** PUT /checklists/config (admin): India times (null means no limit) and weekdays off. */
export class ConfigDto {
  @IsOptional()
  @Matches(CLOCK, { message: 'Use a time like 16:00.' })
  submitBy!: string | null;

  @IsOptional()
  @Matches(CLOCK, { message: 'Use a time like 18:00.' })
  approveBy!: string | null;

  /** Weekdays with no checklist: 0 Sunday … 6 Saturday. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6, { message: 'At least one day a week needs a checklist.' })
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  exemptDays?: number[];

  /** Off: the cluster manager's approval is final (admin still approves salons with no cluster manager). */
  @IsOptional()
  @IsBoolean({ message: 'adminApproval must be true or false.' })
  adminApproval?: boolean;

  /** Off: cluster managers only view, and admin approves alone. */
  @IsOptional()
  @IsBoolean({ message: 'clusterApproval must be true or false.' })
  clusterApproval?: boolean;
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
