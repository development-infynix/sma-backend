import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

type Raw = { value: unknown };
const trim = ({ value }: Raw) => (typeof value === 'string' ? value.trim() : value);
const trimUpper = ({ value }: Raw) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
/** Optional text: trimmed, and blank becomes "not given" (stored as null). */
const optional = ({ value }: Raw) => {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return text === '' ? undefined : text;
};

/** POST /salons (scope.md §6.2): add a salon. Admin only. */
export class CreateSalonDto {
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter a salon name.' })
  @MaxLength(80, { message: 'Salon name must be 80 characters or fewer.' })
  name!: string;

  /** Short uppercase code shown in tables and reports; unique across the chain. */
  @Transform(trimUpper)
  @IsString()
  @Matches(/^[A-Z0-9]{2,6}$/, { message: 'Code must be 2–6 letters or numbers.' })
  code!: string;

  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Enter a location.' })
  @MaxLength(120, { message: 'Location must be 120 characters or fewer.' })
  location!: string;

  /** Optional: the salon manager who will run this salon (role check in the service). */
  @Transform(optional)
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'Choose a salon manager from the list.' })
  managerId?: string;

  /** Optional: the cluster manager who supervises this salon (role check in the service). */
  @Transform(optional)
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'Choose a cluster manager from the list.' })
  clusterId?: string;

  /** Optional opening hours, HH:MM (the service checks closing is after opening). */
  @Transform(optional)
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter the opening time as HH:MM.' })
  openTime?: string;

  @Transform(optional)
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter the closing time as HH:MM.' })
  closeTime?: string;
}
