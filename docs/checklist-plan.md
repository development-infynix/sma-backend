# Checklist plan

Status: **built 2026-12-03; each list submitted on its own since 2026-12-04 (migration `0010_list_submissions`)** (migration `0009_plain_checklist`, applied to the `.env` database). Tests: `backend/test/checklists.e2e-spec.ts` (15), `frontend/src/modules/checklists/checklists.spec.tsx` (7), `backend/src/common/dates.spec.ts` (3).
Calendar, tasks and requests are planned separately, later (client, 2026-12-03).

## Context
Each salon has one checklist a day. The client wants it **plain first**: the salon manager observes, ticks every item
and submits. No approvals, punch-in photo, late marking, closing figures or deep cleaning for now; those can be added
later. Built today: only the `lists` and `list_items` tables and their seed.

## What it does
- One **Checklists** menu.
- **Salon manager:** opens today's checklist for their salon, ticks the items, submits once all are ticked. Sees their
  past days (read only).
- **Cluster manager:** sees their salons' days. **Admin:** every salon's days, plus a **settings** button (top right) to
  add, rename, reorder and delete lists and items.
- **Staff:** never. Hard block in Permissions, locked off like Staff and Salons & Users.
- Statuses: **not started**, **in progress**, **submitted**. A submitted day is locked. A past day never submitted shows
  as **missed**.
- List edits apply from the next new day; days already started keep the items they had (snapshot, BR-16).

## Backend
- Migration: `records(id, salon_id, date, manager_id, status in ('open','submitted'), submitted_at, submitted_by,
  created_at, unique(salon_id, date))` and `record_items(record_id, item_id, list_id, text, sort, checked)`.
  The record and its snapshot are made on the first tick.
- `LOCKED_MENUS.staff` adds `checklists` (`src/permissions/menus.ts` and the frontend's `isLocked`); remove it from
  staff in `role_menus` if present.
- `src/checklists/`: `GET /checklists`; admin: add, rename, reorder, delete items and day lists (at least one item
  per list).
- `src/records/`: `GET /records/:salonId/:date`, `PATCH .../items/:itemId` `{checked}`, `POST .../submit`,
  `GET /records?salonId&from&to` (scoped). Ticking and submitting: the salon's manager, today only.
- `@Menus('checklists')` on all; salon scope (BR-01).

## Frontend
- `routes/_authed/checklists.tsx`: salon manager lands on **Today** (lists with tick boxes, progress, Submit) and a
  **Past days** table; cluster manager and admin get a salons × days table with a salon select and a date range button (calendar), then a day drawer; admin's
  settings button opens the list editor drawer.
- Large tick targets for phones.

## Later
Punch-in photo and late marking, notes, closing with sales and cash, deep cleaning, admin filling in on behalf,
whether Today / History / Records menus merge into this one, calendar and requests.

## Docs
`scope.md` (BR-05–BR-17 marked as replaced by the plain checklist for now, §4.3, §6.2, §7.1, change log),
`auth-plan.md`, `settings-module.md` (locked menu), `design.md`.

## Verification
Integration tests: snapshot on first tick, tick and untick, submit only when all ticked, locked after submit, today
only, salon scope, cluster and admin views, staff blocked, list edits keep old days. Frontend specs per role. Lint and
builds; migration applied to the `.env` database first; Chrome check without changing real data.
