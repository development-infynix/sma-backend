import { ArrayNotEmpty, ArrayUnique, IsArray, IsIn } from 'class-validator';
import { MENUS, type Menu } from './menus.js';

/** PUT /permissions/:role (admin): the whole list of menus the role has from now on. */
export class SaveMenusDto {
  @IsArray({ message: 'Choose the menus.' })
  @ArrayNotEmpty({ message: 'Leave at least one menu on.' })
  @ArrayUnique({ message: 'Each menu can be listed once.' })
  @IsIn(MENUS, { each: true, message: 'Choose menus from the list.' })
  menus!: Menu[];
}
