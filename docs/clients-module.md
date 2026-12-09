# Clients module

Status: **built** (2026-12-09), phases 0–3; the per-role browser walk (phase 4) is the owner's. Migration
`0021_clients` was **applied to the real database** on 2026-12-09.

The client directory is the **source of truth for people the salons serve**. The Sales module will
point at these records (a sale belongs to a client) instead of keeping its own copy of names and
numbers. Adapted from the ExploreWings clients module (`explorewings/docs/client-module.md`), with
its roles mapped onto ours (superadmin → admin, superuser → cluster and salon managers, user →
staff), plus the duplicate check from infynix-os (`infynix-os/backend/docs/clients-module.md`).

Rules it must sit inside: BR-37 (India dates), BR-42 (menu permissions), one round trip per
statement, no query inside a loop. BR-01 salon scope does **not** narrow the directory (D1).

---

## 1. Decisions (owner-confirmed 2026-12-09)

| # | Decision |
|---|---|
| D1 | **One directory for the whole chain.** A client is one record across all salons; a client who visits Edappal and Pattambi is the same client. The record notes the salon that added them. Everyone with the Clients menu sees the full directory. |
| D2 | **Identity: email or phone.** A client needs a name and at least one of email or phone. Each is **unique** when given: email ignoring case and spaces, phone by its digits (§2.2). A duplicate is refused with 409 naming the existing client. |
| D3 | **Import in the first slice:** the explorewings four-step `.xlsx`/`.csv` import, 500 rows a file, and an Imports tab. |
| D4 | **Who does what** (each role also needs the `clients` menu; admin always has it): staff **view and add**; cluster and salon managers also **edit**; admin also **deletes and imports**. |
| D5 | **Deleting a client never deletes a sale.** Once Sales exists, its foreign key to `clients` is `on delete restrict`: a client with sales cannot be deleted. |
| D6 | **The Sales link is designed with Sales.** This module adds no sales columns. |
| D7 | **A new `clients` menu** (BR-42). The migration turns it on for cluster and salon managers; staff start **off** (the directory holds every client's phone number), and admin switches them on from Permissions. |

## 2. The module

### 2.1 Who does what
| | Admin | Cluster manager | Salon manager | Staff |
|---|---|---|---|---|
| See the directory, details, history, imports | always | `clients` menu | `clients` menu | `clients` menu |
| Add a client | yes | yes | yes | yes |
| Edit a client | yes | yes | yes | no |
| Delete clients (one, selected, or an import's) | yes | no | no | no |
| Import a spreadsheet | yes | no | no | no |

Access is `@Menus('clients')` on the controller plus `@Roles(...)` on the write routes, in
`RolesGuard`. The frontend shows only what the signed-in role may do; the server enforces it.

### 2.2 A client
- **Name:** required, trimmed, 1–200 characters.
- **Email:** optional; trimmed, lowercased, a valid address, ≤ 320 characters. Blank = absent.
- **Phone:** optional; stored as **digits only**, 7–15 of them. An Indian number is stored as its
  10 digits: `+91 98765 43210`, `0 98765 43210` and `9876543210` are the same phone (a 12-digit
  number starting `91`, or an 11-digit one starting `0`, loses that prefix). Blank = absent.
  Shown grouped as `98765 43210`.
- **At least one of email or phone** (D2): checked by the DTO, by the service on edit (the patch
  merged with the stored row), and by a database check.
- **Custom fields** (explorewings): a JSON object of text keys and values for anything else the
  salon wants to remember (birthday, hair type, allergies). At most 50; keys ≤ 100 characters,
  values ≤ 1000, trimmed; empty pairs dropped; a key with no value or a value with no key is a
  400; keys unique ignoring case. Shown in the drawer only, never in the list, and not searched.
- **Source:** `manual` (typed in) or `imported` (with its `import_id`).
- **Added by** (`created_by`) and **Added at** (`salon_id`): the salon of the person who added
  them (a staff member's salon, a salon manager's first managed salon); null when admin or a
  cluster manager adds them, and for imports.
- **Duplicates (D2):** before insert or update, one lookup finds another client with the same
  email or phone; 409 `CONFLICT` "A client with this phone number already exists: ‹name›."
  Partial unique indexes make it airtight when two writes race; the service maps a unique
  violation (`23505`) to the same 409.

### 2.3 History
Every client has a **History** tab, from `client_activity_log` (explorewings): one entry per
event, newest first, 20 a page with Load more.
- **Created:** "Added by Anjali at Edappal", or "Imported by Admin in *November list*".
- **Updated:** "Edited by Anjali: phone, email, 2 custom fields" (`meta.changedFields`; an edit
  that changes nothing writes no entry and does not bump `updated_at`).
- Later modules add their own actions (Sales: "Sale at Pattambi").

The entry is written in the same statement as the change (a CTE), never afterwards.

### 2.4 Imports (admin)
Four steps in the browser, as explorewings; the file never reaches the server.
1. **Upload:** one `.xlsx`, `.xls` or `.csv`; the first sheet, first row as headings. Over 500
   non-empty data rows is refused before going on: "This file has more than 500 rows."
2. **Select:** every column is ticked; untick the ones to leave out.
3. **Match:** which column is the name, the email and the phone (common headings pre-selected).
   Name and at least one of email or phone are required. Other ticked columns become custom fields.
4. **Preview:** an import name (required, never pre-filled) and the first five rows.

Import creates a `client_imports` record (`processing`), sends the rows in batches of 100
(`POST /client-imports/:id/batches`), then marks it `completed` (or `failed` if a batch fails;
clients already saved stay, linked to the import). The footer shows a progress bar per batch.
Each row is cleaned as §2.2. A row with no name, no contact, or a bad email or phone is
**skipped**; a row whose email or phone is already a client, or repeats an earlier row of the same
file, is a **duplicate** and skipped too. The summary says "212 added · 9 already clients · 3 skipped".

Parsing uses SheetJS from its **CDN tarball** (scope.md §3: never the npm `xlsx`).

**Deleting** (admin), as explorewings's three flows:
- **An import card's Delete** removes its clients in batches of 100
  (`DELETE /client-imports/:id/clients`, repeated until none remain, with a progress line in the
  confirmation), then the now-empty record (`DELETE /client-imports/:id`).
- **Deleting the record alone** is allowed only once it has no clients (a 400 otherwise). A
  `processing` import left behind by a closed browser can be deleted the same way.
- Deleting clients one by one or by selection lowers the card's live count.

### 2.5 Data
```sql
client_imports(
  id text primary key,
  name text not null check (length(trim(name)) between 1 and 120),
  file_name text not null check (length(trim(file_name)) between 1 and 255),
  status text not null default 'processing' check (status in ('processing','completed','failed')),
  row_count int not null check (row_count between 0 and 500),     -- data rows in the file
  added_count int not null default 0,                              -- clients created
  duplicate_count int not null default 0,
  skipped_count int not null default 0,
  created_by text references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
)
clients(
  id text primary key,
  name text not null check (length(trim(name)) between 1 and 200),
  email text check (email is null or (email = lower(trim(email)) and length(email) <= 320)),
  phone text check (phone is null or phone ~ '^[0-9]{7,15}$'),
  custom_fields jsonb not null default '{}' check (jsonb_typeof(custom_fields) = 'object'),
  source text not null check (source in ('manual','imported')),
  import_id text references client_imports(id) on delete set null,
  salon_id text references salons(id) on delete set null,          -- where they were added
  created_by text references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (email is not null or phone is not null)
)
client_activity_log(
  id bigserial primary key,
  client_id text not null references clients(id) on delete cascade,
  actor_id text references users(id) on delete set null,
  action text not null check (action in ('created','updated')),
  meta jsonb not null default '{}',     -- { source, importId, importName, salonId, changedFields }
  created_at timestamptz not null default now()
)
```
Indexes: unique `clients(email) where email is not null`, unique `clients(phone) where phone is not
null`, `clients(created_at desc, id desc)` for the list, `clients(import_id)`, and
`client_activity_log(client_id, id desc)`. Name search scans the table, which is fine at
thousands of rows; a trigram index comes if it grows past ~50 000.

### 2.6 API (`/api/v1`)
| Route | Who | Notes |
|---|---|---|
| `GET /clients?q&page&importId` | menu | 100 a page, newest first (`created_at desc, id desc`); `q` matches name or email (case-insensitive, `%` and `_` literal) or, when it has digits, the phone's digits. Returns `{ items, total, page, pageSize, totalPages }` from one statement (`count(*) over ()`). Each item carries `importName`, `createdByName`, `salonName`. |
| `GET /clients/:id` | menu | One client, 404 if missing |
| `GET /clients/:id/history?page` | menu | 20 a page, newest first, plus `hasMore` |
| `POST /clients` | menu, every role | `{ name, email?, phone?, customFields? }` → 201; 409 on a duplicate |
| `PATCH /clients/:id` | admin, cluster, manager | Any subset of the create fields; `customFields` replaces the whole object; 409 on a duplicate |
| `DELETE /clients/:id` | admin | 204 |
| `POST /clients/delete` | admin | `{ ids }`, 1–100; returns `{ deleted }`; unknown ids are skipped. A POST, so no proxy drops a DELETE body |
| `GET /client-imports` | menu | Newest first, each with its live `clientCount` |
| `POST /client-imports` | admin | `{ name, fileName, rowCount }` → 201, `processing` |
| `POST /client-imports/:id/batches` | admin | `{ rows: [{ name, email?, phone?, customFields? }] }`, 1–100, while `processing` → `{ added, duplicates, skipped }` |
| `POST /client-imports/:id/complete` / `fail` | admin | `processing` → `completed` / `failed` |
| `DELETE /client-imports/:id/clients` | admin | Deletes up to 100 of its clients → `{ deleted, remaining }` |
| `DELETE /client-imports/:id` | admin | Only once it has no clients (400 otherwise) |

Errors: 400 `VALIDATION`; 403 `FORBIDDEN` (no menu or wrong role); 404; 409 `CONFLICT` for a
duplicate.

### 2.7 Frontend
Files: `src/api/clients.ts` and `src/modules/clients/`: `clients-page.tsx` (tabs, toolbar, table,
cards, paging), `search-dialog.tsx` (the search modal), `client-drawer.tsx` (the add drawer, and the client drawer: Details / History,
inline edit, delete), `client-form.tsx` (add and edit: name, phone, email, custom fields),
`import-wizard.tsx` (the four steps and the batched upload), `sheet.ts` (reading the file, guessing
columns, batching), `imports-panel.tsx` (the cards and their delete flow) and `labels.ts`.
- Route `/_authed/clients`; its loader fetches the first page. Tab, search, page and filter are
  screen state, not in the URL.
- **Clients tab:** a **Search** button (a key like Add) opens a search modal: typed text goes to
  `GET /clients?q=` after a 300 ms pause; ↑/↓ and Enter, or a click, open the client's drawer. Then
  an import filter (All clients, or one import) and **Add** (Form, or Import for admin). Desktop: a table of Name, Phone, Email, Added
  (date and salon) and View. Phone: one card per client. 100 a page with the shared pager.
- **Admin selection:** a tick per row; ticked rows replace Add with a red **Delete (N)**, sent 100
  ids a request with a progress bar in the confirmation. The selection survives paging.
- **Imports tab:** one card per import, in the Checklists day-card pattern: name, status as
  coloured text top right, date · by, a 6px bar splitting the file's rows into added (coral),
  already clients (grey) and skipped (red) with the numbers under it ("212 of 224 rows added ·
  9 already clients · 3 skipped"), then "N clients now" (live) and, for admin, a quiet trash tool.
  The whole card opens its clients in the Clients tab; **Delete** (admin) runs the card flow in §2.4.
- **Drawer:** **Details** (phone, email, added by / at / when, source, custom fields) and
  **History** (§2.3). Edit and Delete in a footer, for those allowed. Edit is inline in the drawer;
  a 409 shows its message under the field it names.
- Design rules in `frontend/design/design.md`; reuses `toast`, `alert`, `loader`, `empty-state`
  and the drawer and tab styles from Calendar.

### 2.8 Not in v1
The Sales link (D6), merging two clients, searching custom fields, client notes or photos,
marketing (birthday messages, offers), export, and a per-salon view of the directory.

## 3. Phases

Each phase ends green on `npm run verify`.

### Phase 0: migration and menu
- `drizzle/0021_clients`: the three tables (§2.5); `role_menus` rows for `clients` for cluster and
  manager (D7).
- Add `clients` to `MENUS` (`src/permissions/menus.ts`) and the frontend list (`src/lib/menus.ts`:
  label, icon, `adminScreens`, `usualOrder`), and `routes/_authed/clients.tsx`.
- `scope.md`: move "client CRM" out of *Out of scope*, add `clients` to BR-42's list, a
  change-log row.
- **Done when:** `db:generate` shows no diff, the migration applies, and the menu shows and hides
  from Permissions.

### Phase 1: clients API
- `src/clients/`: controller, service, DTOs, module; list, get, create, edit, delete, bulk
  delete, history; the duplicate check and the log in the same statement as each write.
- **Done when:** the §5 client blocks pass.

### Phase 2: imports API
- `src/clients/client-imports.*`: create, batches, complete, fail, delete clients, delete record.
- **Done when:** the §5 import block passes, including a full 500-row import.

### Phase 3: frontend
- The five files in §2.7, SheetJS from the CDN tarball.
- **Done when:** add, edit, search, filter, history, import and every delete flow work at 360px and
  1440px; the frontend specs in §5 pass.

### Phase 4: verification
Full `npm run verify`, frontend tests and build, and a browser walk for each role.

## 4. Round-trip budget
At most 4 statements per request after the session guard. No query inside a loop.

| Endpoint | Statements |
|---|---|
| `GET /clients` | the page with its total (1) |
| `GET /clients/:id/history` | one page + `hasMore` (1) |
| `POST /clients` | insert `on conflict do nothing` + log in CTEs (1); a duplicate adds the lookup that names it (2) |
| `PATCH /clients/:id` | begin, lock-select, update + log, commit (4); a duplicate adds the lookup that names it |
| `POST /clients/delete`, `DELETE /client-imports/:id/clients` | one delete (1) |
| `POST /client-imports/:id/batches` | begin, lock the import, insert the batch `on conflict do nothing` + log + counters in CTEs, commit (4) |

## 5. Test matrix
Backend `test/clients.e2e-spec.ts`:
- **Access:** each route per role, with and without the menu; staff add but cannot edit; only
  admin deletes and imports.
- **Validation:** name required; email or phone required, on create and when an edit would clear
  both; bad email; phone digits and the `+91` / `0` prefixes; custom-field limits and duplicate keys.
- **Duplicates:** same email in another case, same phone written differently, on create and edit
  (409 naming the client); an edit keeping its own phone is fine; two racing creates give one 409.
- **List:** paging and total, search by name, email and phone digits, `%` typed literally, the
  import filter.
- **History:** created and updated entries with actor and changed fields; a no-change edit writes
  none.
- **Imports:** batches count added / duplicate / skipped correctly, including duplicates inside
  one batch; batches refused once completed; a 500-row import; the card delete flow; the record
  delete refused while it has clients.

Frontend `src/modules/clients/*.spec.tsx`: the toolbar per role; the form's validation and a 409;
the drawer's edit and history; each import step, including the 500-row limit and the matching
rules; the delete flows' progress.

## 6. Open items
- **Browser walk** for each role, at 360px and 1440px (phase 4).
- **Selection** (admin) is kept in the browser tab's session storage: it survives a reload and
  paging, is cleared by Clear, after a delete, or when the tab closes, and is never loaded for
  another role.
