import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Actor } from '../auth/actor.js';
import { CalendarService } from '../calendar/calendar.service.js';
import { isDayOff } from '../checklists/checklists.service.js';
import { addDays, daysBetween, todayInKolkata } from '../common/dates.js';
import { ContestsService, type ContestSummary } from '../contests/contests.service.js';
import { PG_POOL } from '../db/tokens.js';
import { DeepCleanService } from '../deepclean/deepclean.service.js';
import { LeavesService, type Leave } from '../leaves/leaves.service.js';
import type { PermissionKey } from '../permissions/menus.js';
import { PointsService } from '../points/points.service.js';
import { AHEAD_DAYS, NOTICES, OWN_TASKS, ownColumns, soon, type Own } from './own.js';

/** Contests shown; each joined one is read for the reader's place in it. */
const CONTESTS = 3;
const AWARDS = 3;
const WAITING = new Set<Leave['status']>(['pending', 'hr_approved']);

/** A staff member's dashboard (docs/dashboard.md): only their own work; nothing of a menu they do not have. */
@Injectable()
export class MyDashboardService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly calendar: CalendarService,
    private readonly contests: ContestsService,
    private readonly deepCleans: DeepCleanService,
    private readonly leaves: LeavesService,
    private readonly points: PointsService,
  ) {}

  async read(actor: Actor) {
    const today = todayInKolkata();
    const { menus } = actor;
    const salonId = actor.salonIds[0];
    if (!salonId) return { today, menus, salon: null };

    const has = (key: PermissionKey) => menus.includes(key);
    const month = `${today.slice(0, 7)}-01`;
    const [points, stars, cleans, events, notices, contests, leaves, dayOff, now] = await Promise.all([
      this.points.mine(actor),
      this.points.stars(actor),
      has('deepclean') ? this.deepCleans.list(actor, 'open', 1) : null,
      has('calendar') ? this.calendar.list(actor, { from: today, to: addDays(today, AHEAD_DAYS - 1), except: 'announcement' }) : null,
      has('notices') ? this.calendar.current(actor, NOTICES) : null,
      has('contests') ? this.contests.list(actor, 'live', 1) : null,
      has('leaves') ? this.leaves.list(actor, { mine: 'true', from: month, to: '9999-12-31' }) : null,
      isDayOff(this.pool, today),
      this.now(actor, salonId, today),
    ]);
    const me = stars.people.find((person) => person.id === actor.id);
    return {
      today,
      menus,
      salon: { id: salonId, name: now.name },
      points: {
        month: points.month,
        total: points.total,
        sources: bySource(points.awards),
        latest: points.awards.slice(0, AWARDS),
        star: { needed: stars.rule.points, progress: me?.progress ?? 0, stars: me?.stars ?? 0 },
      },
      report: has('reports') ? { filed: now.report, dueTime: now.dueTime, lateClosed: now.lateClosed, dayOff } : null,
      deepCleans: cleans?.items ?? null,
      events: events && { soon: soon(events.items), toAnswer: now.toAnswer, failed: now.failed },
      contests: contests && (await this.withPlaces(actor, contests.items)),
      leaves: leaves && {
        daysOff: daysOff(leaves.items, month),
        waiting: leaves.items.filter((leave) => WAITING.has(leave.status)).length,
        coming: leaves.items
          .filter((leave) => leave.to >= today && (leave.status === 'approved' || WAITING.has(leave.status)))
          .sort((a, b) => a.from.localeCompare(b.from)),
      },
      notices,
    };
  }

  /** Those they are in first, then those they can join or that are still to come; `place`: once they have done a task. */
  private withPlaces(actor: Actor, items: ContestSummary[]) {
    const shown = items.filter(({ me }) => me !== 'removed').sort((a, b) => Number(b.me === 'joined') - Number(a.me === 'joined'));
    return Promise.all(
      shown.slice(0, CONTESTS).map(async (contest) => {
        if (contest.me !== 'joined' || !contest.mine?.count) return { ...contest, place: null };
        const { participants } = await this.contests.get(actor, contest.id);
        return { ...contest, place: participants.findIndex(({ userId }) => userId === actor.id) + 1 || null };
      }),
    ).then((list) => ({ items: list, more: shown.length - list.length }));
  }

  private async now(actor: Actor, salonId: string, today: string): Promise<Own & { name: string }> {
    const result = await this.pool.query<Own & { name: string }>(
      `with ${OWN_TASKS} select s.name, ${ownColumns('$3')} from salons s where s.id = $2`,
      [actor.id, salonId, today],
    );
    return result.rows[0]!;
  }
}

function bySource(awards: Array<{ label: string; points: number }>) {
  const sums = new Map<string, number>();
  for (const { label, points } of awards) sums.set(label, (sums.get(label) ?? 0) + points);
  return [...sums].map(([label, points]) => ({ label, points })).sort((a, b) => b.points - a.points);
}

/** The month's days off as Leaves counts them: approved, and unapproved leave; only the part inside the month. */
function daysOff(leaves: Leave[], month: string): number {
  const last = addDays(`${addDays(month, 31).slice(0, 7)}-01`, -1);
  return leaves
    .filter((leave) => leave.from <= last && (leave.status === 'approved' || (leave.status === 'rejected' && leave.attendance === 'unapproved')))
    .reduce((sum, { from, to, half }) => {
      if (half !== 'full') return sum + 0.5;
      return sum + daysBetween(from < month ? month : from, to > last ? last : to) + 1;
    }, 0);
}
