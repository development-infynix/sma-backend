# Deep clean (2026-12-18)

A deep clean is created by hand for a salon and a date, done by the salon's manager, then approved. Nothing
repeats by itself.

## Who does what

| Who | What |
| --- | --- |
| Admin | Creates for any salon, approves, deletes any until it is submitted |
| Cluster manager with the Deep clean menu | The same for their own salons; deletes only those they created |
| Salon manager with the menu | Fills in their salon's; never creates |
| Staff with the menu | Only look; never create |

The menu (Settings, Permissions) is the only switch: a cluster manager without it cannot open, create or
approve. Admin then approves their salons' deep cleans alone, so none is stuck.

## Creating

- One or more salons and one date (today to a year ahead): one deep clean for each, all or none. A salon has at
  most one on a date.
- What to tick (1 to 50 items) is its own, written by whoever creates it. There is no shared list: the seeded
  `lists.kind` `deepclean` one is not used. No item has points: the deep clean has one number.
- Points: its own (`deep_cleans.points`), allowed while the rule is on with `custom`, or null for the default.
  With the rule on and no default set, only its own points work. With the rule off it gives none.

## Settings (admin, the gear)

| Setting | Stored as |
| --- | --- |
| Approval: cluster manager then admin, or cluster manager only | `settings` `deepclean_admin_approval` (`off`: cluster only) |
| Photos required | `settings` `deepclean_photos_required` (`off`: optional), read at submit |

`GET` and `PUT /deepclean/settings`, both at once.

## Doing it

The salon manager, from its date on; later is allowed and shown as late. Ticks and photos save at once. Submit
needs every item ticked and, while photos are required, both of them, before and after (`DC_INCOMPLETE` otherwise),
with an optional note. It is then locked.

## Approval

- The cluster manager, then admin; or the cluster manager alone (settings), also for those already waiting for admin
  when that is chosen. The checklists' own switch does not count here.
- **Redo** instead, at whoever's turn it is: a note is required. The after photo and every approval are removed; the
  ticks and the before photo stay. The salon manager submits again and it is approved from the start.

## Points

The final approval gives them once (`source` `deepclean`, `source_id` the deep clean, `earned_on` its date) to the
salon's active staff and its manager. The default is the one in force at that moment. Nothing while the rule is off.

## Status

`approved`, `submitted`, `redo`, `upcoming` (before its date), `due` (on it), `overdue` (after it). Worked out on read.

## Endpoints (`/deepclean`)

`GET ?view=open|done&page=`, `GET :id`, `POST` (admin, cluster), `DELETE :id` (admin, cluster), `PATCH :id/items`,
`POST :id/photos/before|after` and `POST :id/submit` (salon manager), `POST :id/approve`, `POST :id/redo` (admin, cluster).

Tables: `deep_cleans`, `deep_clean_items`, `deep_clean_approvals` (migration `0049_deep_cleans`). Photos: files disk,
`deepclean/<id>/`. A replaced photo's file is kept.
