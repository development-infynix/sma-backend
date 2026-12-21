# Dashboard (2026-12-19)

One screen that tells admin how the chain is doing, and a cluster manager how their salons are, and what needs them. It only reads what the other modules
record: it has no table, no setting and no migration of its own. It replaces the dashboard of `scope.md` M10, whose
punch-in and closing figures the app does not record.

## Who has it

Admin, for the whole chain, every cluster manager, for their own salons (owner, 2026-12-19), every salon manager, a different
and shorter one about their salon's day, and every staff member, one about their own work (owner, 2026-12-21; both below). HR has
none, and staff only while they have some menu. It is a fixed screen,
like Settings: not a menu permission, so it is not in Settings, Permissions. All start on it after signing in.

## The cluster manager's view

The same screen and design, filtered on the server to the salons they run. Decided by the owner, 2026-12-19:

| # | Question | Answer |
| --- | --- | --- |
| DB1 | What does Leaves show? | **Names, dates and the reason** the person wrote, for their salons' managers and staff: who is away, coming up, or still waiting for HR or admin. View only: no approving, and no leave in *Needs you*. HR's and admin's decision notes stay in Leaves |
| DB2 | Which client total, when the client list is the whole chain's? | **Clients who have ever paid at their salons**; "new" are those whose first payment there was in the month |
| DB3 | Which late tasks? | **Only their own**: tasks they gave or were given, as in their Calendar (calendar-module.md D4) |
| DB4 | Who gets it? | **Every cluster manager, always**; no switch in Permissions |
| DB5 | And when the cluster manager's approval tier is off? | **View only** (owner, 2026-12-21): they still see their salons' data, with nothing to approve and no line for it in *Needs you* |

Following from those:

- **Needs you** is what they can act on: checklists and deep cleans at the cluster manager's turn, contests sent in,
  tasks waiting for their answer, and what is late. A salon without a target is left out: only admin sets targets.
- **A menu switched off** for cluster managers in Permissions takes its card, its line in *Needs you* and its figures
  with it, so the dashboard never shows what their menus do not.

The bar has New task, New meeting and Post notice for all three roles, each only with its menu (Tasks & meetings, Notices); they
open the usual drawer on the dashboard (owner, 2026-12-21).

## The salon manager's view

What they do themselves, few cards, each openable or done on the spot (owner, 2026-12-21: "less content, but the ones they have
should be well made"). `GET /dashboard/salon`, salon managers only; a part whose menu they do not have is null and has no card.

| Part | Shows | Done here |
| --- | --- | --- |
| Top bar | Their salon and the date | New task, New meeting, Post notice |
| Today's checklist | Each list's ticks, the closing time, the approval or the rejection note; the last 14 days | Tick and submit a list |
| Your report | Filed or not, when it is due, whose approval it waits for | A button to Reports |
| Deep clean | The one to deal with first: redo, then the soonest; how much is ticked | |
| Your team today | Each staff member: report filed, on leave, or a leave within 7 days; staff reports at the manager's step | |
| Sales | The month against the target, today's takings, what each day left must bring | |
| Tasks and meetings | Theirs for the next 7 days (a task for several people once), those late or waiting for their answer | Open one and act on it |
| Notices | The 3 latest still in force; how many acknowledged their own | Read and acknowledge |

No contests, rewards or client counts: those stay in their menus.

## The staff member's view

Only their own work (owner, 2026-12-21). `GET /dashboard/mine`, staff only; a part whose menu they do not have is null and has no card.

| Part | Shows | Done here |
| --- | --- | --- |
| Top bar | Their name, salon and the date | New task (for themselves), Apply for leave |
| Your points | This month's points and what gave them, the latest three, the way to the next star | |
| Your report | As the salon manager's | A button to Reports |
| Deep clean | Their salon's, view only: the salon manager fills it in | |
| Tasks and meetings | As the salon manager's; each says who gave it | Open one and act on it |
| Your contests | At most three, those they are in first: tasks done, their place on the leaderboard once they did one, those open to join | Join, update tasks, submit |
| Your leave | Days off this month; leave approved or waiting, from today on | Open one |
| Notices | The 3 latest still in force | Read and acknowledge |

No sales or target: a payment knows who recorded it, not who did the service, and staff never see targets (sales-module.md S16).

## What it answers, in order

| Card | Question | Finding it states |
| --- | --- | --- |
| Collection | Will the month reach its target? | Ahead of or behind an even pace, and what each day left must bring |
| Needs you | What waits for the reader, and what is slipping? | One line each, opening its screen; nothing waiting is left out |
| Totals | How big are we, and is today in hand? | Clients, team, checklists, reports, people away |
| Salons against target | Who carries the month, who is behind? | Salons with no payment recorded, else the one furthest behind |
| How it came in | Service or product? Cash, UPI or card? | The product share against the share the targets ask for |
| Contests, Deep clean, Leaves | What is running, coming or stuck? | Live, else upcoming, else none scheduled |
| Checklists, 14 days | Which salon skips its days? | The salon that missed the most |
| Staff by salon | Where is the team? | How many staff, across how many salons |

Every finding is worked out from the figures beside it (`frontend/src/modules/dashboard/insights.ts`), never typed in.

## Rules

- **Collection** is paid payments by `paid_on`; cancelled ones never count. The target is the sum of the salons'
  targets, as on Sales, Targets.
- **Even pace**: target × days gone ÷ days in the month, today counted as gone.
- **Last month** is compared up to the same day, so 19 days are set against 19 days.
- **The month picker** moves the money, new clients and deep clean counts. What needs admin, today's totals, contests,
  leaves and the 14 days of checklists are always as of now.
- **The modules' own rules** decide each status: checklists (`RecordsService`), contests, deep cleans and targets are
  read through their services, so the dashboard cannot disagree with their screens.
- **Waiting for admin** means admin can act now: a checklist the cluster manager already approved (last 31 days), a
  deep clean at admin's turn, a contest sent in, a leave past HR (or HR's own, or any while admin approval is off),
  a report whose next step is admin's, and an answer on a task admin gave. A cluster manager's list follows the same
  rule, so nothing shows for a module where their approval is switched off (DB5).
- **Reports today** expects every active cluster manager, salon manager and staff member; none on a day off.

## API

`GET /dashboard?month=YYYY-MM` (admin, cluster manager; this India month when left out; a future month is `400`). One request for the
whole screen; its statements run side by side. `role` and `menus` say whose view it is and which cards it has.

## Left for later

Trends over several months, comparing clusters and staff ranking belong to Analytics.
