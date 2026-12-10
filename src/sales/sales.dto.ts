import { Type } from 'class-transformer';
import { IsDefined, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export const MAX_AMOUNT = 999_999_999;
const ID = /^[\w-]{1,64}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const METHODS = ['cash', 'upi', 'card'] as const;
export type Method = (typeof METHODS)[number];
export const STATUSES = ['paid', 'cancelled', 'all'] as const;

/** GET /sales/targets: this India month when left out. */
export class MonthDto {
  @IsOptional()
  @Matches(MONTH, { message: 'month must be YYYY-MM.' })
  month?: string;
}

/** One role's monthly target (S19). */
export class RoleAmountsDto {
  @IsInt({ message: 'Enter the service target in rupees.' })
  @Min(0, { message: 'A target cannot be negative.' })
  @Max(MAX_AMOUNT, { message: 'A target can be at most 99,99,99,999.' })
  service!: number;

  @IsInt({ message: 'Enter the product target in rupees.' })
  @Min(0, { message: 'A target cannot be negative.' })
  @Max(MAX_AMOUNT, { message: 'A target can be at most 99,99,99,999.' })
  product!: number;
}

/**
 * PUT /sales/targets/:salonId/:month: the salon manager's target and the one each staff member is
 * to reach (S19). The server sets the salon's target from them.
 */
export class SaveTargetsDto {
  @IsDefined({ message: 'Send the salon manager’s target.' })
  @ValidateNested()
  @Type(() => RoleAmountsDto)
  manager!: RoleAmountsDto;

  @IsDefined({ message: 'Send the staff target.' })
  @ValidateNested()
  @Type(() => RoleAmountsDto)
  staff!: RoleAmountsDto;
}

/** PATCH /sales/settings */
export class SalesSettingsDto {
  @IsInt({ message: 'Choose the closing day.' })
  @Min(1, { message: 'Choose a day from 1 to 28.' })
  @Max(28, { message: 'Choose a day from 1 to 28.' })
  targetCloseDay!: number;
}

/** GET /sales/payments */
export class ListPaymentsDto {
  @IsOptional()
  @Matches(MONTH, { message: 'month must be YYYY-MM.' })
  month?: string;

  @IsOptional()
  @Matches(ID, { message: 'salonId must be a salon id.' })
  salonId?: string;

  @IsOptional()
  @IsIn(METHODS, { message: 'Choose cash, UPI or card.' })
  method?: Method;

  @IsOptional()
  @IsIn(STATUSES, { message: 'Choose paid, cancelled or all.' })
  status?: (typeof STATUSES)[number];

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
}

/** GET /sales/payments/clients */
export class PickerDto {
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Search for at most 100 characters.' })
  q?: string;
}

/** A client typed in with the payment (S13), cleaned like Clients. */
export class NewClientDto {
  @IsString({ message: 'Enter the client’s name.' })
  @MaxLength(300)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  email?: string;
}

/** POST /sales/payments */
export class RecordPaymentDto {
  @IsOptional()
  @Matches(ID, { message: 'Choose a client.' })
  clientId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => NewClientDto)
  newClient?: NewClientDto;

  @Matches(ID, { message: 'Choose a salon.' })
  salonId!: string;

  @Matches(DATE, { message: 'Choose a date.' })
  paidOn!: string;

  @IsInt({ message: 'Enter the service amount in rupees.' })
  @Min(0, { message: 'An amount cannot be negative.' })
  @Max(MAX_AMOUNT, { message: 'An amount can be at most 99,99,99,999.' })
  service!: number;

  @IsInt({ message: 'Enter the product amount in rupees.' })
  @Min(0, { message: 'An amount cannot be negative.' })
  @Max(MAX_AMOUNT, { message: 'An amount can be at most 99,99,99,999.' })
  product!: number;

  @IsIn(METHODS, { message: 'Choose cash, UPI or card.' })
  method!: Method;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'The note can be at most 500 characters.' })
  note?: string;
}

/** PATCH /sales/payments/:id: only what is sent changes. */
export class UpdatePaymentDto {
  @IsOptional()
  @Matches(ID, { message: 'Choose a client.' })
  clientId?: string;

  @IsOptional()
  @Matches(DATE, { message: 'Choose a date.' })
  paidOn?: string;

  @IsOptional()
  @IsInt({ message: 'Enter the service amount in rupees.' })
  @Min(0, { message: 'An amount cannot be negative.' })
  @Max(MAX_AMOUNT, { message: 'An amount can be at most 99,99,99,999.' })
  service?: number;

  @IsOptional()
  @IsInt({ message: 'Enter the product amount in rupees.' })
  @Min(0, { message: 'An amount cannot be negative.' })
  @Max(MAX_AMOUNT, { message: 'An amount can be at most 99,99,99,999.' })
  product?: number;

  @IsOptional()
  @IsIn(METHODS, { message: 'Choose cash, UPI or card.' })
  method?: Method;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'The note can be at most 500 characters.' })
  note?: string;
}

/** POST /sales/payments/:id/cancel */
export class CancelPaymentDto {
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'The reason can be at most 500 characters.' })
  reason?: string;
}

/** GET /sales/payments/:id/history */
export class PaymentPageDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;
}
