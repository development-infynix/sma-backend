import { ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsOptional } from 'class-validator';
import { PERMISSION_KEYS, type PermissionKey } from './menus.js';

/** PUT /permissions/:role (admin): the whole list of menus and tabs the role has from now on. */
export class SaveMenusDto {
  @IsArray({ message: 'Choose the menus.' })
  @ArrayNotEmpty({ message: 'Leave at least one menu on.' })
  @ArrayUnique({ message: 'Each menu can be listed once.' })
  @IsIn(PERMISSION_KEYS, { each: true, message: 'Choose menus from the list.' })
  menus!: PermissionKey[];

  /**
   * The saving screen lists Notices. Without it (a screen that predates Notices), Notices keeps its
   * current setting whatever menus says.
   */
  @IsOptional()
  @IsBoolean({ message: 'withNotices must be true or false.' })
  withNotices?: boolean;
}
