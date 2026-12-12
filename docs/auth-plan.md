
Status: M2 is built, and so are the `staff` role and accounts (BR-39), the activity log (BR-41) and menu permissions (BR-42, 2026-12-03). BR-38 and BR-40 are **not built**. Where this file and `scope.md` differ, `scope.md` wins.
Target: M2 (built); staff in M3 item 7.

---

## 1. Roles and hierarchy

Four roles. One chain per deployment (no `tenant_id`).

```
admin            head office — all salons, final approval, all settings
  └── cluster    cluster manager — salons where salons.cluster_id = me, level-1 approval
        └── manager   salon manager — the salon where salons.manager_id = me
              └── staff  staff — the salon in users.salon_id; submits own work (§10)
```

Each level approves the one below, through the salon (BR-38). Permissions for `staff`: §10.

```sql
users.role TEXT NOT NULL CHECK (role IN ('admin','cluster','manager','staff'))
```

Manager and cluster allocations are columns on `salons`; staff have one on `users`:

| Allocation | Where it lives | Cleared when |
|---|---|---|
| manager → salon | `salons.manager_id` | role changes away from `manager`. Kept on deactivation (BR-03) |
| cluster → salons | `salons.cluster_id` | role changes away from `cluster`. Kept on deactivation (BR-03) |
| staff → salon | `users.salon_id` (staff only) | role changes away from `staff`, or the salon is archived. Kept on deactivation (BR-03) |

A person with no allocation sees the empty state, not a blank screen: `You are not allocated to a salon yet. Ask your admin.`

## 2. Transport and session

- httpOnly cookie `session`, `SameSite=Lax`, `Secure` in production, `Path=/`.
- Server-side `sessions` table; no JWT, no token readable by JS.
- One week from sign-in, used or not (owner, 2026-12-10; was 12 h absolute and 4 h idle). No idle
  limit. `last_seen_at` is still touched per request (throttled) for the record. Cookie `Max-Age=604800`.
- Logout deletes the row, not just the cookie.
- Disabled user: every request `401`, session row deleted immediately (BR-03).
- CSRF: `SameSite=Lax` + `Origin` check on every non-GET.
- Passwords: bcryptjs, cost 10. Failed sign-ins: 10 a minute per address, 20 per account (`429 RATE_LIMITED`); wrong current passwords count the same way. Known weak points, accepted for an internal app (client, 2026-12-04): `settings-module.md` §5.6, gaps 13 and 14. Gaps 15 and 16 fixed 2026-12-04.

```sql
sessions(
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,   -- sha256 of the cookie value
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  ip TEXT, user_agent TEXT
)
```

## 3. Actor

Resolved once per request, cached on the request object, two queries (session and user, then salons and menus together).

```ts
type Role = 'admin' | 'cluster' | 'manager' | 'staff'

type Actor = {
  id: string
  name: string
  role: Role
  salonIds: string[]          // every salon this actor may read/write
  clusterSalonIds: string[]   // subset reachable as a cluster manager
  menus: Menu[]               // menus of the role, from role_menus (BR-42); [] for admin, who has all
}
```

| Role | `salonIds` |
|---|---|
| `admin` | all non-archived salons |
| `cluster` | `where cluster_id = actor.id` |
| `manager` | `where manager_id = actor.id` |
| `staff` | the salon in `users.salon_id` (scope for lookups only; staff read only their own submissions) |

`clusterSalonIds` is `[]` for every role except `cluster`.

## 4. Enforcement — every request

1. **Route policy** — `@Roles('admin','cluster')` on the controller method. User management in `/settings` is hard-coded for admin, cluster and salon managers (not a menu permission). `RolesGuard` checks role; the service checks scope.
2. **Scope guard** — `assertSalonAccess(actor, salonId)` at the top of the service for any `:salonId` in the path → `403 OUT_OF_SCOPE` (never 404, per BR-01).
3. **Query narrowing** — every list passes `scopeSalonIds(actor)` into `where salon_id = ANY($1)`.

A route guarded by layer 1 only fails BR-01. Review checklist for M2–M9.

Error codes: `401 UNAUTHENTICATED`, `403 ACCOUNT_DISABLED`, `403 OUT_OF_SCOPE`, `403 FORBIDDEN` (authenticated, wrong role or menu off), `429 RATE_LIMITED`.

## 5. Module access matrix

Legend: **W** full write · **A** approve/verify in scope · **w** write within own salon only · **R** read in scope · **–** no access.

| Module | admin | cluster | manager | staff |
|---|---|---|---|---|
| Auth / session | W | W | W | W |
| Bootstrap (shell) | R | R | R | R |
| Salons (create/edit/archive) | W | R | R | – |
| Salons (allocation) | W | – | – | – |
| Admin, cluster and manager accounts | W | R (own managers) | – | – |
| Staff accounts | W | W (own salons) | W (own salon) | – |
| Own submissions (tasks, reports, later features) | W | W | W | W |
| Approve / send back submissions (BR-38) | A (any) | A (own salons) | A (own staff) | – |
| Settings | W | R | R | – |
| Menu permissions (BR-42) | W | – | – | – |
| Checklists (editor) | W | R | R | – |
| Salon day checklist (tick, submit) | R | R | w (own salon, today) | – |
| Daily record (punch/tick/notes/submit/close) | W (on behalf, BR-40) | – | w | – |
| Daily record (approve / reject) | A | A (level 1) | – | – |
| Daily record (read) | R | R | R | – |
| Sales (view / performance) | R | R | R | – |
| Sales (manual entry / upload / targets) | W | – | – | – |
| Targets (read) | R | R | – | – |
| Contests (create/edit/end) | W | W (own cluster) | – | – |
| Contest entries (log / delete own) | – | – | w | – |
| Contest verification | A | A | – | – |
| Incentives (roll-up + CSV) | R | R | – | – |
| Tasks (create/edit/delete) | W | W (own cluster) | – | – |
| Tasks (complete / reopen) | – | – | w (assignee) | w (assignee) |
| Notices (publish / delete / ack grid) | W | W (own salons) | – | – |
| Notifications (inbox / ack) | R | R | R | R |
| Deep cleaning (fill / photos / complete) | W (on behalf, BR-40) | – | w | – |
| Deep cleaning (verify / redo) | A | A | – | – |
| Deep cleaning (schedule controls) | W | – | – | – |
| Dashboard | R (chain) | R (cluster) | – | – |
| History / records browser | R (all) | R (cluster) | R (own) | – |
| Photos | R | R | R | own submissions |

Notes that matter when implementing:

- `admin` may punch, tick, submit and close **on behalf of** the manager; the trail records it, and evidence and lock rules still apply (BR-40).
- The default chain is `cluster`: the cluster manager's approval finishes the salon day. With `cluster_admin`, admin approves second.
- `manager` and `staff` never create contests, contests never write on their behalf.
- Nothing is granted by ownership of a row: `PATCH /contests/:id` and `PATCH /tasks/:id` are "creator **or** admin" — the creator check happens in the service, not the guard.

## 6. Menu / navigation access

Sidebar on ≥ 960 px, top bar + bottom tabs below. Nav shows `actor.menus` (BR-42), plus the hard-coded Settings screen for admin, cluster and salon managers. Admin can turn the 10 registered permission menus on or off per role (`role_menus`); Dashboard, Deep clean, Contests and Incentives are not built, so they are greyed out, last before Settings, and cannot be switched yet. Settings is not a permission, and Checklists is locked off for staff. A menu that is off is not shown, its address redirects to the landing page, and its API answers 403.

| Route | Screen | admin | cluster | manager | staff |
|---|---|---|---|---|---|
| `/login` | Login | ✓ | ✓ | ✓ | ✓ |
| `/dashboard` | Dashboard | ✓ chain | ✓ cluster | – | – |
| `/today` | Today (4 gated steps) | – | – | ✓ | – |
| `/sales` | Sales | ✓ (targets/upload tabs) | ✓ (pace) | ✓ (my sales) | – |
| `/records` | Records browser | ✓ all | ✓ cluster | – | – |
| `/history` | Last 30 days | – | – | ✓ | – |
| `/tasks` | Tasks & meetings | ✓ all | ✓ own + created | ✓ assigned | ✓ assigned |
| `/notices` | Notices | ✓ | ✓ | – | – |
| `/notifications` | Inbox | ✓ | ✓ | ✓ | ✓ |
| `/deepclean` | Deep cleaning | ✓ queue + schedule | ✓ verification | ✓ fill | – |
| `/contests` | Contests | ✓ all + create | ✓ verify + cluster | ✓ entries | – |
| `/incentives` | Incentives + CSV | ✓ | ✓ | – | – |
| `/settings` | Settings; cluster: Salons & Staffs | ✓ | ✓ scoped users and salons | – | – |
| `/settings` as Staff | Staff | – (Settings → Users) | – (Salons & Staffs) | ✓ own staff | – |
| `/checklists` | Checklists: days, and the editor for admin | ✓ + editor | ✓ own salons | ✓ today + past days | – (locked) |

Bottom tabs (mobile): `admin` → Dashboard, Approvals, Sales, Notices, More; `cluster` → Dashboard, Approvals, Sales, Tasks, More; `manager` → Today, Sales, Inbox, Tasks, More; `staff` → Tasks, Inbox.

Badges (`/bootstrap.unreadCount` plus per-module counts): `manager` — unsubmitted today, unread, open tasks, deepclean due, rejected banner; `cluster` — pending level-1, to-verify cleaning, pending contest entries, unread; `admin` — pending final, to-verify cleaning, pending contest entries, unread; `staff` — unread only.

## 7. Landing route on login

If this menu is off, the first menu the person has (`landingRoute(actor)`, BR-42).

| Role | Redirect |
|---|---|
| `admin` | `/sales` (until Dashboard is built) |
| `cluster` | `/sales` (until Dashboard is built) |
| `manager` | `/today` |
| `staff` | `/tasks` |

## 8. Endpoint guard table

Every endpoint in `scope.md` §6.2, with the guard it must carry. `scoped` = §4 layers 2 + 3 (service must call `assertSalonAccess`).

| Endpoint | Guard |
|---|---|
| `GET /health` | public |
| `POST /auth/login` | public |
| `POST /auth/logout`, `POST /auth/password` (own password), `GET /auth/me` | any session |
| `GET /bootstrap` | any session |
| `GET /salons` | any session, narrowed |
| `POST/PATCH/DELETE /salons*` | `@Roles('admin')` |
| `GET /users` | `@Roles('admin','cluster','manager')`, narrowed: cluster = managers and staff of own salons, manager = own staff |
| `POST/PATCH /users*`, `PATCH /users/:id/active`, `/password` | `@Roles('admin','cluster','manager')`; non-admin only for `staff` targets in scope, and never a role change (BR-39) |
| `GET /settings` | any session |
| `PATCH /settings` | `@Roles('admin')` |
| `GET /checklists`, `GET /records*` | `@Roles('admin','cluster','manager')` + `@Menus('checklists')`, scoped |
| `PATCH /records/.../items/:itemId`, `POST /records/.../submit` | the salon's manager, today only |
| `POST/PUT/PATCH/DELETE /checklists*` | `@Roles('admin')` |
| `POST /records/:salonId/:date/punch-in` | `@Roles('manager','admin')` + own salon (admin on behalf, BR-40) |
| `PATCH /records/.../items/:id`, `.../items/tick-all`, `.../notes/:listId` | `@Roles('manager','admin')` + own salon (admin on behalf, BR-40) |
| `POST /records/.../submit`, `.../close` | `@Roles('manager','admin')` + own salon (admin on behalf, BR-40) |
| `POST /records/.../approve`, `.../reject` | `@Roles('admin','cluster')` + `approverMay(actor, record, settings)` |
| `GET /records/:salonId/:date` | `@Roles('admin','cluster','manager')`, scoped |
| `GET /records`, `GET /records/history` | scoped / `@Roles('manager')` for history; never `staff` |
| `GET /records/pending` | `@Roles('admin','cluster')` |
| `GET /dashboard` | `@Roles('admin','cluster')` |
| `GET /sales`, `GET /sales/performance` | scoped |
| `POST /sales/manual`, `/sales/import/preview`, `/sales/import/commit`, `GET /sales/template` | `@Roles('admin')` |
| `GET /targets` | `@Roles('admin','cluster')` |
| `PUT /targets`, `POST /targets/copy` | `@Roles('admin')` |
| `GET /contests` | any session, narrowed |
| `POST /contests` | `@Roles('admin','cluster')` |
| `PATCH/DELETE /contests/:id`, `POST /contests/:id/end` | creator or `@Roles('admin')` |
| `POST /contests/:id/entries`, `DELETE /entries/:id` | `@Roles('manager')` + own salon + entry `pending` |
| `PATCH /entries/:id/verify`, `POST /contests/:id/verify-all` | `@Roles('admin','cluster')` + in scope |
| `GET /incentives`, `GET /incentives.csv` | `@Roles('admin','cluster')` |
| `GET /tasks` | scoped: assignee sees own, creator sees tracking |
| `POST /tasks` | `@Roles('admin','cluster')` |
| `PATCH/DELETE /tasks/:id` | creator or `@Roles('admin')` |
| `POST/DELETE /tasks/:id/done` | assignee only (`manager` or `staff`) |
| `GET /notices` | `@Roles('admin','cluster')`, publisher-scoped |
| `POST/DELETE /notices*` | `@Roles('admin','cluster')` |
| `GET /notifications`, `POST /acks`, `POST /acks/all` | any session |
| `GET /deepclean` | any session, narrowed; verify queue only `admin`/`cluster` |
| `GET /deepclean/:salonId/:date` | scoped |
| `PATCH /deepclean/.../items/:itemId`, `.../notes`, `.../photo`, `.../complete` | `@Roles('manager','admin')` + own salon (admin on behalf, BR-40) |
| `POST /deepclean/.../verify`, `.../redo` | `@Roles('admin','cluster')` + in scope |
| `GET /photos/:key` | scoped by the owning record's salon |

`approverMay(actor, record, settings)` for the salon day (staff and other submissions use the shared BR-38 rule in `lib/approval.ts`):

```ts
if (actor.role === 'admin') return record.status === 'pending_cluster' || record.status === 'pending_admin'
if (actor.role !== 'cluster') return false
return actor.clusterSalonIds.includes(record.salonId) && record.status === 'pending_cluster'
```

## 9. `/auth/me` and `/bootstrap` shape

```ts
// GET /auth/me
{ data: { id, name, role, salonIds, clusterSalonIds, menus } }

// GET /bootstrap
{ data: {
    user: { id, name, role, salonIds, clusterSalonIds, menus },
    salons: [{ id, name, code, location, managerName, clusterName }],
    settings: { chain, closingRule, openTime, dcStart, dcEvery, dcWindow },
    checklists: { day: [...], closing: {...}, deepclean: {...} },
    unreadCount: number
} }
```

The frontend builds its nav from `user.role` and `user.menus` (BR-42, admin: all) and must never trust them for authorisation — every screen re-checks server-side.

## 10. `staff` — decided 2026-12-02

- Logs in, lands on `/tasks`, sees only their own tasks, submissions and inbox.
- Submits work; the salon manager approves or sends it back (BR-38). Never approves.
- Does not punch in, tick, submit or close the salon day, and cannot see records, sales, contests, incentives, salons, other people, checklists, settings or the dashboard.
- Accounts are created and managed per BR-39.

## 11. Tests required (M2)

`test/auth.e2e-spec.ts`

- login with bad password → `401`, no cookie set; 6th attempt inside 10 min → `429`.
- login with disabled account → `403 ACCOUNT_DISABLED`; their allocations are unchanged.
- cookie is `httpOnly`, `SameSite=Lax`, absent from every response body.
- `/auth/me` without cookie → `401`; with cookie → shape of §9.
- logout deletes the `sessions` row (assert the row is gone, not just the cookie).
- no idle expiry: backdate `last_seen_at` 3 days → still `200`; absolute expiry: backdate `created_at` 7 days 1 minute → `401`.
- non-GET without `Origin` → `403`.

`test/scope.e2e-spec.ts` (BR-01, one case per role per resource)

- `cluster` reading another cluster's salon → `403 OUT_OF_SCOPE` (not 404).
- `manager` reading another salon's record → `403`.
- `staff` write attempt on the salon day (tick, submit, close) → `403 FORBIDDEN`; reading another person's submission → `403`.
- `manager` editing staff of another salon → `403 OUT_OF_SCOPE`; editing a non-staff account or changing a role → `403 FORBIDDEN`.
- `manager` calling an admin-only endpoint → `403 FORBIDDEN`.
- every list endpoint returns only rows inside `scopeSalonIds(actor)`.
- role change away from `manager` clears `salons.manager_id` (BR-03).

## 12. Doc changes

Done in `scope.md` on 2026-12-02 (§2, §4.1, §5, §6.2, §7.1, §9 M3, §13, §17).

## 13. Open questions

Kept in `scope.md` §13: who gives staff tasks, which reports staff submit, and reversing a finished approval. Staff seeing incentive figures: no.
