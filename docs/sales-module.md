# Sales module, slice 1: Targets and Payments

Status: **built** (2026-12-09): slice 1, Targets and Payments. Screens as built in §2.2 and §2.3
(salon and payment cards, per-salon target drawer, docked total). The revenue view comes in a later slice
and will read these tables.

The Sales menu gets two tabs first: **Targets** (admin sets each salon's monthly service and product
targets; managers see theirs) and **Payments** (each payment a salon takes, recorded against a
client). The third tab, the revenue view (targets against what was taken, pace, day by day, as in the
prototype `Salon Manager Assessment.html` and `scope.md` BR-18–BR-21), comes in a later slice and
will read these tables.

- Related: [clients-module.md](clients-module.md) (every payment names a client),
  [auth-plan.md](auth-plan.md) (roles, scope, menu access), `scope.md` §4.4 and BR-18–BR-21 (the
  planned daily figures, targets and pace), BR-01 (scope), BR-42 (menu permissions).
- Scope change: `scope.md` lists "POS, billing, invoices, GST, payments" as out of scope. Recording
  payments is now in (owner, 2026-12-09); billing, invoices, GST and payment gateways stay out.

## 1. Decisions (owner-confirmed 2026-12-09)

| # | Decision |
| --- | --- |
| S1 | **Two tabs first: Targets and Payments.** The revenue view comes later. |
| S2 | **Targets: admin only sets them.** Monthly, per salon, a **service** and a **product** amount in whole rupees. Cluster and salon managers see them, view only, as **a card per salon**. |
| S3 | **Who sees which targets:** admin every salon; a cluster manager the salons under them, plus their cluster's total; a salon manager their own salon. |
| S4 | **No separate cluster target.** A cluster's target is the sum of its salons' targets (the prototype's "cluster stretch" is not built). |
| S5 | **A payment** = client (from Clients, or added on the spot), date, **service amount**, **product amount**, **method** (cash, UPI or card) and an optional note. The salon is the recorder's. |
| S6 | **Payments are recorded by** salon managers, staff and cluster managers (and admin). |
| S7 | **Payments are seen by salon:** staff and salon managers their salon's, cluster managers their salons', admin all. The owner chose this knowing staff then see every payment of their salon, with client names and phones (§7, V15). |
| S8 | **Changing a payment:** whoever recorded it can edit or cancel it **until the end of the India day on which they recorded it** (`created_at`); after that only admin can. Every change is kept in the payment's history. |
| S9 | **Tab permissions:** admin turns each Sales tab on or off per role in Settings › Permissions, as switches under the Sales menu. |
| S10 | **Default tab access** (the migration): cluster and salon managers get Sales with **Targets and Payments**; staff get Sales with **Payments only**. |
| S11 | **Payment date:** today by default. Staff, salon and cluster managers may choose today or any of the **7 days before it** (8 dates in all); admin any past date. Never a future date. The same window applies when an edit changes the date. |
| S12 | **Payments are cancelled, never deleted on their own.** A payment is **Paid** or **Cancelled**. Cancelling (with an optional reason) keeps it in the list, marked Cancelled, muted, with its total struck through, and leaves it out of every total. A cancelled payment cannot be edited or un-cancelled; record a new one instead. Cancelling follows S8. The one way a payment is deleted is with its client (S15). |
| S13 | **The client: pick or add.** The record drawer has two options: **Select client** (search by name or phone, server-side) or **Add new client** (name plus phone or email). Adding creates the client in the Clients directory with the usual duplicate rules; a duplicate is offered for picking instead. The picker shows name and phone to everyone who records payments, even where the Clients menu is off (owner-confirmed, §7, V15). |
| S14 | **One bill, one payment, split.** A payment carries both a **service** and a **product** amount; either may be zero, not both. |
| S15 | **Deleting a client deletes their payments.** `payments.client_id` cascades. Every Clients delete confirmation (one client, a selection, an import's clients) warns with the number of payments that go too, when there are any: "3 payments are recorded for this client. Deleting the client deletes them and their history too." Their `payment_activity_log` rows cascade with them. |
| S16 | **Staff never get Targets.** `sales:targets` is locked for staff in Permissions, like Staff and Checklists (BR-39 style). |
| S17 | **Targets closing day.** Admin sets a day of the month (1–28, default 5) in the **Target settings** drawer. A month's targets can be set or changed **until the end of that day of the same month** (India time); after it they are read-only for everyone. Future months are always open. **The closing day freezes target figures only, never payments**: that month's payments are recorded, edited and cancelled all month under S8 and S11 (§2.2). |
| S18 | **Import from last month, per salon** (owner, revised 2026-12-09). Each salon's target drawer offers **Import** while the month is open and someone there had a target last month; it fills both role targets and saves only with **Save**. The first plan, one bulk **Copy from last month** for every salon, was dropped, and its endpoint removed (2026-12-10). |
| S19 | **Role targets; the salon target follows from them** (owner, 2026-12-10). Each month admin sets two targets per salon, each with **Service** and **Product**: the **salon manager**'s, and a **staff** target that every staff member at the salon is to reach (no names, one figure for all). The salon's target is never typed: the server sets it to the manager's (when the salon has an active manager) plus the staff target × the salon's active staff, in the same statement as the save, so the salon cards, cluster totals and Payments read it as before. The staff count is taken at save time; a salon whose staff changes later keeps its target until it is saved again. Same closing day (S17) and Import (S18). Cluster and salon managers see the role targets read-only; staff still have no Targets tab (S16). How achievement is measured against a role target (a **Served by** on each payment) is a later decision. |

## 2. The module

### 2.1 Who does what

| Action | admin | cluster | manager | staff |
| --- | --- | --- | --- | --- |
| See Targets (`sales:targets`) | all salons | own salons + cluster total | own salon | never (S16) |
| Set or change targets (open month) | yes | no | no | no |
| Target settings (closing day) | yes | no | no | no |
| See Payments (`sales:payments`) | all | own salons | own salon | own salon |
| Record a payment | any salon | one of own salons | own salon | own salon |
| Edit or cancel a payment | any, any time | own entries, same India day | own entries, same India day | own entries, same India day |

A tab key is only ever held together with the `sales` menu (§2.4), so a tab permission always means
the person also has Sales.

### 2.2 Targets

- **Bar:** the month menu (this month by default; earlier months to look back; the next two months
  to set ahead). Its foot, and the button's tooltip, say **"Targets open until 5 Dec"** or
  **"Targets closed on 5 Dec"** (S17). Admin also gets a gear button that opens the **Target
  settings** drawer (closing day), in the style of the Reports settings drawer.
- **Closing day: targets freeze, payments do not.** Once a month is closed (S17) its target figures
  are read-only for everyone, admin included (`409` on a save), while payments for that month keep
  being recorded, edited and cancelled under their own rules (S8, S11). The people at a salon must
  keep recording all month, or `achieved` would stop on the closing day. Future months are always
  open. So the number a salon is measured against is frozen while the result against it keeps
  moving: a back-dated payment recorded after the closing day (allowed within S11's 7 days) still
  raises that month's `achieved` and progress bar.
- **Cards, one per salon,** grouped under each cluster with the group's head showing the number of
  salons and their total ("3 salons · ₹12,00,000 target"); salons with no cluster come last.
  Archived salons never show.
  - A card shows the salon, its manager, the month's **total** as the lead figure, then the
    **Service** and **Product** split under a hairline. A chevron marks that it opens.
  - A salon with no target row is a dashed, unfilled card: "+ Set target" for admin while the month
    is open, "No target set" otherwise.
  - Saving `0` in both fields **deletes** the row, so "no target" is always the absence of a row.
  - When the month has no target rows and the viewer cannot set any, the page shows one empty state
    ("No targets for December 2026") instead of the cards.
- **Salon card:** the salon's name, a progress bar of paid sales this month against its target
  (percentage beside it; green at 100% or more, "—" with no target), Service and Product, and the
  **Target** as the card's footer (label left, amount or "+ Set target" right). Empty cards keep the
  same rows, so every card is the same height.
- **A card opens the salon's target drawer, in view or edit mode:**
  - **View mode** (any salon with a target; the only mode for cluster and salon managers, and for a
    closed month): the salon's progress bar (paid sales of the target, percentage), its service and
    product targets; a **Team** card with a progress bar for the salon manager and for each staff
    member, by name: the paid payments that person **recorded** at the salon this month against
    their role's target (the owner's choice: recorded by is the measure, 2026-12-10); the role
    targets; last month; the Salon card. Admin, month open, gets **Edit targets** in the footer.
  - **Edit mode** (admin, month open; a salon with no target opens straight in it): the form below.
    **Cancel** returns to view mode, or closes the drawer when there is no target yet.
  - **Admin, month open:** a
    **Salon manager** card (the manager's name, or "Not assigned", in its title strip) and a
    **Staff** card (the staff count in its title strip), each with Service and Product fields
    (grouped as ₹6,00,000 when not being typed in); the Staff card shows "Total for 4 staff". No
    staff names are listed. Then the **last month** card with an **Import** button in its head
    (S18: fills both roles; "Imported" once the fields match), and a **Salon** card (manager,
    cluster, targets open until / closed on). Docked above **Cancel** and **Save**, a sub-footer shows
    the month's salon target live (service · product split, total). Save is enabled only when a
    figure changed, and toasts with the new salon total.
  - **Everyone else, or a closed month:** a **Role targets** card ("Salon manager", "Each staff
    member": total with the service / product split, or "No target"), with the salon target in the
    same docked sub-footer.
  - The drawer shows one centred loader until last month's figures and the role targets arrive,
    then everything at once.
- **Who sees which cards:** admin, every live salon; cluster manager, their salons; salon manager,
  their salon. All but admin are view only.
- **Amounts:** whole rupees, `0` to `99,99,99,999` (999,999,999), `en-IN` grouping (₹6,00,000).
  Payments use the same cap.

### 2.3 Payments

- **Bar** (one row of keys, as design.md's bar): **Search** (modal, name or phone, within the
  month, in the Clients search style), a **filter funnel** (Salon for admin and cluster with more
  than one salon; Status: Paid by default, Cancelled, Paid and cancelled; Method: any, Cash, UPI,
  Card), the **month** menu and **+ Payment** (record).
- **Cards, one per payment,** at every width (a grid on desktop, one column on phones), 100 a page,
  newest first. A card shows the client's name and phone, the **total**, the date (and the salon
  for admin and cluster) and the status as plain text: **Paid** in the success colour,
  **Cancelled** muted. A cancelled card is muted with only its total struck through. Every other
  detail is in the drawer the card opens.
- **Footer:** docked to the bottom of the screen at every width (from the sidebar's edge on
  desktop): the count ("2 payments", with the pager when there is more than one page) and the
  month's **total** of the matching **paid** payments across all pages, labelled "Paid" when
  cancelled payments are also shown. Cancelled payments never count; when only cancelled payments
  are shown, the footer shows just the count.
- **Empty:** "No payments in December 2026" with the payments illustration, or "No payments match"
  when the filters hide everything.
- **Record payment:** a drawer with:
  - **Client** (S13): tabs **Select client** (a search box, name or phone, server-side after a
    pause; skeleton rows while it loads) or **Add new client** (name, then phone and email; saved
    to Clients together with the payment; a duplicate shows the existing client to pick).
  - **Salon** (cluster: one of theirs; admin: any live salon; shown, not chosen, when there is only
    one). A staff member or salon manager with no salon sees "You are not allocated to a salon
    yet." and cannot record.
  - **Date** (S11) and **Method** (Cash, UPI, Card) side by side; **Service ₹** and **Product ₹**
    (at least one above zero) with a live total; **Note** (optional, 500 characters).
- **A card opens the payment drawer:** Details (payment, amounts, recorded by and when, and the
  cancel reason) and History (created, edited with what changed, cancelled), using the shared
  History timeline. **Edit** and **Cancel payment** show while S8 allows and the payment is paid;
  cancelling asks for confirmation and an optional reason.
- **Phones:** the bar's tabs and four keys scale down to share one row down to 360px.

### 2.4 Data

```
sales_settings                       -- one row
  id               boolean primary key default true check (id)
  target_close_day integer not null default 5 check (target_close_day between 1 and 28)
  updated_by       text references users(id) on delete set null
  updated_at       timestamptz not null default now()

sales_targets
  salon_id   text not null references salons(id) on delete restrict
  month      date not null check (extract(day from month) = 1)   -- the first of the month
  service    integer not null default 0 check (service between 0 and 999999999)
  product    integer not null default 0 check (product between 0 and 999999999)
  updated_by text references users(id) on delete set null
  updated_at timestamptz not null default now()
  primary key (salon_id, month)

sales_role_targets                    -- S19; migrations 0024 (create) and 0025 (drop sales_person_targets)
  salon_id   text not null references salons(id) on delete restrict
  month      date not null check (extract(day from month) = 1)
  role       text not null check (role in ('manager', 'staff'))
  service    integer not null default 0 check (service between 0 and 999999999)
  product    integer not null default 0 check (product between 0 and 999999999)
  updated_by text references users(id) on delete set null
  updated_at timestamptz not null default now()
  primary key (salon_id, month, role)

payments
  id            text primary key          -- crypto.randomUUID(), as clients
  salon_id      text not null references salons(id) on delete restrict
  client_id     text not null references clients(id) on delete cascade   -- S15
  paid_on       date not null
  service       integer not null default 0 check (service between 0 and 999999999)
  product       integer not null default 0 check (product between 0 and 999999999)
  method        text not null check (method in ('cash', 'upi', 'card'))
  note          text check (char_length(note) <= 500)
  status        text not null default 'paid' check (status in ('paid', 'cancelled'))   -- S12
  cancel_reason text check (char_length(cancel_reason) <= 500)
  cancelled_at  timestamptz
  cancelled_by  text references users(id) on delete set null
  recorded_by   text references users(id) on delete set null
  created_at    timestamptz not null default now()
  updated_at    timestamptz not null default now()
  check (service + product > 0)
  check ((status = 'cancelled') = (cancelled_at is not null))
  index (salon_id, paid_on desc)
  index (client_id)

payment_activity_log
  id         bigserial primary key
  payment_id text not null references payments(id) on delete cascade
  actor_id   text references users(id) on delete set null
  action     text not null check (action in ('created', 'updated', 'cancelled'))
  meta       jsonb not null default '{}'   -- the changed fields, from → to
  created_at timestamptz not null default now()
  index (payment_id, id desc)   -- the History tab
```

**Tab permissions** reuse `role_menus`, beside the menu keys:

- `src/permissions/menus.ts` keeps `MENUS` as the sidebar list and adds
  `TABS = { sales: ['sales:targets', 'sales:payments'] }` and `PERMISSION_KEYS` (the menus, then the
  tab keys). `SaveMenusDto` validates against `PERMISSION_KEYS`; `orderMenus` keeps the tab keys,
  after the menus; `LOCKED_MENUS.staff` adds `sales:targets` (S16).
- **Two save rules** in `PermissionsService.save`: a menu's tab keys are dropped when the menu is
  off; a menu with tabs cannot be on with none of them ("Turn on at least one Sales tab.").
- `GET /permissions` keeps its shape: per role, one flat list of keys, tab keys included.
- The session's `menus` list carries the tab keys. Because of the two rules, holding a tab key means
  holding `sales`, so `@Menus('sales:payments')` alone guards reads and writes alike.
- The frontend keeps tab keys out of the sidebar list; Sales shows when at least one tab is on.

### 2.5 API (`/api/v1`)

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/sales/settings` | `sales:targets` | `{targetCloseDay}` |
| PATCH | `/sales/settings` | admin | `{targetCloseDay}` 1–28 |
| GET | `/sales/targets?month=` | `sales:targets` | the caller's live salons with that month's targets and `achieved` (paid sales that month, cancelled ones never counted), manager and cluster names, plus `open`, `closesOn` and `hasAny` (the month has at least one target row); one statement |
| GET | `/sales/targets/:salonId/:month/roles` | `sales:targets`, scope | the salon's active manager's name, its active staff count, and the `manager` and `staff` targets with last month's (`service`, `product`, `lastService`, `lastProduct`) and `people`: the salon manager, then the active staff, each with `achieved`, the paid sales they recorded at the salon that month (S19); one statement |
| PUT | `/sales/targets/:salonId/:month` | admin | `{manager: {service, product}, staff: {service, product}}` (S19): upsert each role, or delete its row at `0/0`; then the salon's row is set to manager (if it has an active manager) + staff × active staff, deleted at `0/0`. `409` once the month is closed ("March targets closed on 5 March."). One statement; returns the salon's new target |
| GET | `/sales/payments` | `sales:payments` | `month`, `salonId?`, `method?`, `status?`, `q?`, `page`; page + count + paid-only totals from one statement |
| GET | `/sales/payments/clients?q=` | `sales:payments` | the client picker: name and phone, 20 matches. Declared before `/:id` |
| GET | `/sales/payments/:id` | `sales:payments` | one payment |
| GET | `/sales/payments/:id/history?page=` | `sales:payments` | its log, newest first, 20 a page; `{items, page, hasMore}` |
| POST | `/sales/payments` | `sales:payments` | `{clientId}` or `{newClient}` (S13: created in the same transaction), `salonId`, `paidOn`, amounts, method, note; the log row in the same statement |
| PATCH | `/sales/payments/:id` | `sales:payments`, S8 | `paidOn`, `service`, `product`, `method`, `note`, changed fields only, paid payments only; a changed date is checked against S11. The client and salon cannot change: cancel and record again |
| POST | `/sales/payments/:id/cancel` | `sales:payments`, S8 | `{reason?}`; paid → cancelled plus the log row; `409` if already cancelled |

Errors:
- A salon outside the caller's scope (a `salonId` in a body or filter, or a payment of another
  salon) is **`403 OUT_OF_SCOPE`**, as BR-01 and `auth-plan.md` §4 require.
- An id that does not exist is `404`.
- S8 refusals are `403` ("Only admin can change a payment after the day it was recorded.").

Clients additions for S15:
- `GET /clients/:id` returns `paymentCount`; `GET /client-imports` returns each import's
  `paymentCount`.
- `POST /clients/payment-count` (admin) `{ids}`, up to 1,000 → `{count}`, called in chunks by the
  selection's delete confirmation.

### 2.6 Frontend

- `/_authed/sales` becomes the Sales screen: the Settings tab layout with **Payments** and
  **Targets** (only the tabs the person has; someone with just one gets that screen alone, with no tab
  row, e.g. staff with Payments). The last tab opened is kept in the browser
  (`localStorage`, key `sales:tab`) and reopened on reload; with nothing stored, or a stored tab
  the person no longer has, the first allowed tab opens. Clients and Checklists remember theirs the
  same way (`clients:tab`, `checklists:tab`), through the shared `useStoredTab` hook.
- The screen fits the window, as Checklists: the bar (tabs, filters, actions) stays on top and only
  the panel under it scrolls, with the app's thin scrollbar; the window itself never scrolls. On
  phones the bar is not pinned separately. Payments' docked total stays at the window's foot.
- `src/api/sales.ts`, `src/modules/sales/`: `sales-page.tsx` (tabs, remembered with
  `src/lib/stored-tab.ts`, and the bar the panels portal into), `filters.tsx` (month menu, filter funnel), `targets-panel.tsx` (salon cards),
  `target-drawer.tsx` (a salon's role targets and its worked-out target, import from last month), `sales-settings-drawer.tsx`
  (closing day), `payments-panel.tsx` (payment cards, docked total), `payment-search.tsx` (search
  modal), `payment-drawer.tsx` (record, details, history), `client-picker.tsx` (search with
  skeleton rows), `labels.ts`.
- Shared: `EmptyState` gains the `payments` and `targets` illustrations; `Loader` gains `small`;
  any drawer body holding only a loader centres it.
- Settings › Permissions: under the Sales switch, two indented switches, **Targets** and
  **Payments**, disabled while Sales is off; staff's Targets is locked with its reason.
- Clients: the three delete confirmations add the S15 warning.

### 2.7 Not in this slice

The revenue view (achieved against target, pace, yesterday card, day by day), Excel upload of daily
figures, cluster stretch targets, refunds, receipts and printing, payment gateways, GST.

## 3. Phases

### Phase 0: migration, permissions, docs
- Tables in §2.4, migration `0022_sales`: the `sales_settings` row; `role_menus` rows for S10
  (`sales`, `sales:targets`, `sales:payments` for cluster and manager; `sales`, `sales:payments` for
  staff).
- Tab keys and the two save rules (§2.4) in the backend; the staff lock (S16); the Permissions
  screen's switches.
- Doc alignment: `auth-plan.md` §5, §6 and §8 (staff now reach Sales › Payments) and `scope.md`
  (payments into scope, the Sales screens, the change log).

### Phase 1: targets API and tab, with Target settings
### Phase 2: payments API
### Phase 3: payments tab (cards, drawer, client picker, history)
### Phase 4: Clients delete warnings (S15)
`paymentCount` in the Clients API and the warning in the three confirmations.

### Phase 5: verification
Backend integration tests, frontend tests, rendered checks at 1440px and 360px in both themes, then
the owner's walk through each role.

## 4. Round-trip budget

Every request also runs the session guard's two queries (`auth-plan.md` §3). The cap per request is
**6 statements including the guard**.

| Request | Guard | Handler | Total |
| --- | --- | --- | --- |
| `GET /sales/targets`, `/sales/targets/.../roles`, `GET /sales/settings` | 2 | 1 | 3 |
| `PUT /sales/targets/...`, `PATCH /sales/settings` | 2 | 1 | 3 |
| `GET /sales/payments`, `/clients`, `/:id`, `/:id/history` | 2 | 1 | 3 |
| `POST /sales/payments` (picked client) | 2 | 1 (insert + log in CTEs) | 3 |
| `POST /sales/payments` with a new client | 2 | begin, insert client, insert payment + log, commit (4) | 6 |
| `PATCH /sales/payments/:id`, `POST …/cancel` | 2 | begin, lock-select, update + log, commit (4) | 6 |

Error paths are exempt from the cap: a duplicate client adds the lookup that names it (7 with the
guard), and only on the way to the 409.

## 5. Test matrix

- **Permissions:** a tab switched off hides the tab and refuses its API; a tab saved while Sales is
  off is dropped; Sales on with no tab is refused; staff can never get Targets; the defaults (S10).
- **Targets (S19):** the salon target is the manager's plus the staff target once for each active
  staff member; 0/0 clears a role, and the salon with both; last month shown per role; both roles
  required, amounts validated; edits refused after the closing day (India time, the day itself
  still open) and allowed for future months; the closing day saved by admin only; cluster sees
  only their salons and the right total, a manager only theirs, staff never; archived salons never
  listed; another role cannot write; one handler statement for each read and save.
- **Sales screen:** reopens the last tab after a reload; a tab the person no longer has falls back
  to the first allowed one (stored tabs are cleared between frontend tests).
- **Payments:**
  - each role records in its own salon only; a cluster manager cannot pick another cluster's salon
    (`403 OUT_OF_SCOPE`); an unallocated staff member or manager is refused;
  - amounts: one zero accepted, both zero refused (DTO and database); method validated;
  - date window per role (S11), including the 7th day before today and refusing the 8th; a future
    date refused; re-checked when an edit changes the date;
  - a new client is created with the payment; a duplicate is refused with the existing client named
    and nothing saved; a concurrent duplicate is the same 409;
  - the recorder edits and cancels on the same India day and is refused after midnight; admin any
    time; a cancelled payment cannot be edited or cancelled again; two concurrent cancels give one
    success and one 409; two concurrent edits are applied one after the other (row lock), each logged;
  - totals leave out cancelled payments with every status filter, including All;
  - the history records each change; another salon's payment is `403`, an unknown id `404`.
- **Clients (S15):** deleting a client deletes their payments; `paymentCount` is right for a
  client, an import and a selection.

## 6. Open items

- The revenue tab (next slice) decides whether achieved figures come from these payments or from an
  upload (`scope.md` BR-18/BR-19).

## 7. Review by agent 2 (2026-12-09) and resolutions

Agent 2's verdict on the first draft: **"Sound direction, not ready to implement."** S1–S14 were
traceable and the slice boundary clear, with five blocking findings (V1–V5) and ten smaller ones. All
are resolved in this version:

| # | Finding | Resolution | Where |
| --- | --- | --- | --- |
| V1 | `client_id uuid` cannot reference `clients.id`, which is `text` | `payments.id`, `client_id` and `payment_id` are `text`; ids from `crypto.randomUUID()` as in Clients | §2.4 |
| V2 | Tab keys do not fit the flat `MENUS` list, DTO, ordering or locks | `TABS` and `PERMISSION_KEYS`; DTO validates the full list; ordering, `GET /permissions` shape, staff lock and the two save rules defined | §2.4 |
| V3 | Out-of-scope answered `404`; BR-01 requires `403 OUT_OF_SCOPE` | Out-of-scope salons and payments are `403 OUT_OF_SCOPE`; only unknown ids are `404` | §2.5 Errors |
| V4 | Staff and Targets contradicted each other | Owner: staff never get Targets, locked like Staff and Checklists (S16) | §1, §2.1, §2.4 |
| V5 | S8 did not say which day ends the window, or whether the date can change | The window ends with the India day of `created_at`; an edit may change the date within S11 | S8, S11, §2.5 |
| V6 | Amount caps differed | One cap, 999,999,999, for targets and payments | §2.2, §2.4 |
| V7 | `month` not checked; no way to clear a target | `month` checked to be the 1st; `0/0` is "No target set" and clears a target | §2.2, §2.4 |
| V8 | Copy rule undefined | Owner: copy only while the month is empty and open; live salons only (S18). Owner also added the closing day (S17) | §1, §2.2, §2.5 |
| V9 | `/payments/clients` could be read as an id | Declared before `/:id` | §2.5 |
| V10 | `/sales/targets` but `/payments` | Every path under `/sales/` | §2.5 |
| V11 | Budgets left out the session guard | Guard counted in every row; cap 6 including it | §4 |
| V12 | Reads checked only the tab key | The save rules make a tab key imply `sales`, so one rule covers reads and writes | §2.1, §2.4 |
| V13 | `status=All` totals could include cancelled | Totals are paid-only by statement, whatever the filter; tested | §2.3, §5 |
| V14 | Unallocated staff or manager recording | "You are not allocated to a salon yet." and refused | §2.3, §5 |
| V15 | Privacy of S7 and S13 | Owner confirmed both knowingly | S7, S13 |
| 7.3 | Missing tests | All nine added to the matrix | §5 |
| 7.4 | Other docs out of step | `auth-plan.md` §5/§6/§8 and `scope.md` updated in Phase 0 | §3 |

Since the review the owner also decided S15 (client deletes cascade to payments, with a warning),
replacing the draft's "a client with payments cannot be deleted".

### 7.1 Follow-up by agent 2 (second check, 2026-12-09)

A second check of this version confirmed V1–V15 are resolved. Five minor points remain, none
blocking:

| # | Point | Where | Suggested fix |
| --- | --- | --- | --- |
| F1 | S12 says payments are "never deleted", but S15 cascades a client delete into their payments, and `payment_activity_log` cascades too, so the payment history goes with them | S12, S15, §2.4 | Reword S12 as "never deleted individually" and note the history loss in the S15 warning copy |
| F2 | No index on `payment_activity_log.payment_id`, read by the history query (`client_activity_log` has one) | §2.4 | `index (payment_id, id desc)` |
| F3 | "Entering `0` in both clears a target" does not say whether the row is deleted or kept at `0/0`; the S18 copy rule depends on it | §2.2, §2.5 | Say which, and define `hasAny` as any non-zero target |
| F4 | The duplicate-client lookup inside the 409 path can take a request to 7 statements with the guard | §4 | State that error paths are exempt from the cap, or count it |
| F5 | Test matrix gaps: a concurrent edit (only concurrent cancels are covered); the history page parameter is not named (20 a page); PATCH's allowed fields are not listed; "previous 7 days" is not said to be inclusive | §5, §2.5 | Add the edit race test; name the fields and the page parameter |

**Resolutions (applied in this version):**

| # | Resolution | Where |
| --- | --- | --- |
| F1 | S12 now reads "never deleted on their own" and names S15 as the one exception; the S15 warning says the payments' history goes too | S12, S15 |
| F2 | `index (payment_id, id desc)` on `payment_activity_log` | §2.4 |
| F3 | Saving `0/0` deletes the target row; "no target" = no row; `hasAny` = at least one row for the month | §2.2, §2.5 |
| F4 | Error paths are exempt from the cap; the duplicate lookup (7 with the guard) is named | §4 |
| F5 | Edit race test added; PATCH fields listed (client and salon fixed); history `page` parameter and response named; S11 is today plus the 7 days before it, tested at both edges | S11, §2.5, §5 |
