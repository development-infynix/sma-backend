/**
 * The task workflow as data (calendar-module.md §2.3). The service and the `permissions` sent to the
 * frontend both read this table, so what the screen offers and what the server accepts never differ.
 *
 * Who: A = the assignee, C = the creator, S = admin. A rule marked `reviewed` applies when the
 * creator and the assignee differ, `self` when they are the same person, `both` always.
 */

export const TASK_STATUSES = [
  'assigned',
  'in_progress',
  'on_review',
  'on_hold',
  'cancel_requested',
  'completed',
  'cancelled',
  'failed',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Open: not completed or cancelled. */
export const OPEN_STATUSES: readonly TaskStatus[] = ['assigned', 'in_progress', 'on_review', 'on_hold', 'cancel_requested', 'failed'];

/** A task can be edited (title, description, deadline, priority) in these statuses, by C or S. */
export const EDITABLE_STATUSES: readonly TaskStatus[] = ['assigned', 'in_progress', 'on_hold', 'failed'];

/** A task can be deleted only once cancelled: anything else keeps its record (cancel first to remove a mistake). */
export const DELETABLE_STATUSES: readonly TaskStatus[] = ['cancelled'];

export const TASK_ACTIONS = [
  'start',
  'submit',
  'approve',
  'reject',
  'complete',
  'hold',
  'resume',
  'request_cancel',
  'approve_cancel',
  'decline_cancel',
  'withdraw_cancel',
  'cancel',
  'request_extension',
  'approve_extension',
  'decline_extension',
  'withdraw_extension',
  'extend',
  'reassign',
] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export type Who = 'A' | 'C' | 'S';
export type FieldRule = 'required' | 'optional';
/** The input fields an action takes. */
export type ActionField = 'note' | 'remarks' | 'reason' | 'holdUntil' | 'holdReason' | 'until' | 'deadline' | 'assigneeId';
export type Fields = Partial<Record<ActionField, FieldRule>>;

export type TaskRule = {
  action: TaskAction;
  label: string;
  from: readonly TaskStatus[];
  /** `previous`: back to previous_status. `same`: the status does not change (failed → assigned on an approved extension). */
  to: TaskStatus | 'previous' | 'same';
  who: readonly Who[];
  mode: 'reviewed' | 'self' | 'both';
  /** The fields it takes; a function when they depend on who acts. */
  fields?: Fields | ((who: ReadonlySet<Who>) => Fields);
  /** Only with a pending extension request (true), or only without one (false). */
  extension?: boolean;
};

export const TASK_RULES: readonly TaskRule[] = [
  { action: 'start', label: 'Start', from: ['assigned'], to: 'in_progress', who: ['A'], mode: 'both' },
  { action: 'submit', label: 'Submit for review', from: ['in_progress'], to: 'on_review', who: ['A'], mode: 'reviewed', fields: { note: 'optional' } },
  { action: 'approve', label: 'Approve', from: ['on_review'], to: 'completed', who: ['C', 'S'], mode: 'reviewed', fields: { remarks: 'optional' } },
  { action: 'reject', label: 'Reject', from: ['on_review'], to: 'assigned', who: ['C', 'S'], mode: 'reviewed', fields: { note: 'required' } },
  { action: 'complete', label: 'Mark complete', from: ['in_progress'], to: 'completed', who: ['A'], mode: 'self', fields: { remarks: 'optional' } },
  {
    action: 'hold',
    label: 'Put on hold',
    from: ['assigned', 'in_progress'],
    to: 'on_hold',
    who: ['A', 'C', 'S'],
    mode: 'both',
    // The assignee must say why; the creator or admin may.
    fields: (who) => who.has('C') || who.has('S')
      ? { holdUntil: 'required', holdReason: 'optional' }
      : { holdUntil: 'required', holdReason: 'required' },
  },
  { action: 'resume', label: 'Resume', from: ['on_hold'], to: 'previous', who: ['C', 'S'], mode: 'both' },
  {
    action: 'request_cancel',
    label: 'Request cancel',
    from: ['assigned', 'in_progress', 'on_hold'],
    to: 'cancel_requested',
    who: ['A'],
    mode: 'reviewed',
    fields: { reason: 'required' },
  },
  { action: 'approve_cancel', label: 'Approve cancel', from: ['cancel_requested'], to: 'cancelled', who: ['C', 'S'], mode: 'reviewed' },
  { action: 'decline_cancel', label: 'Decline cancel', from: ['cancel_requested'], to: 'previous', who: ['C', 'S'], mode: 'reviewed', fields: { note: 'optional' } },
  { action: 'withdraw_cancel', label: 'Withdraw cancel request', from: ['cancel_requested'], to: 'previous', who: ['A'], mode: 'reviewed' },
  { action: 'cancel', label: 'Cancel task', from: OPEN_STATUSES, to: 'cancelled', who: ['C', 'S'], mode: 'both', fields: { reason: 'optional' } },
  {
    action: 'request_extension',
    label: 'Request more time',
    from: ['assigned', 'in_progress', 'failed'],
    to: 'same',
    who: ['A'],
    mode: 'reviewed',
    fields: { until: 'required', reason: 'required' },
    extension: false,
  },
  {
    action: 'approve_extension',
    label: 'Approve extension',
    from: OPEN_STATUSES,
    to: 'same',
    who: ['C', 'S'],
    mode: 'reviewed',
    fields: { deadline: 'optional' },
    extension: true,
  },
  { action: 'decline_extension', label: 'Decline extension', from: OPEN_STATUSES, to: 'same', who: ['C', 'S'], mode: 'reviewed', fields: { note: 'optional' }, extension: true },
  { action: 'withdraw_extension', label: 'Withdraw extension request', from: OPEN_STATUSES, to: 'same', who: ['A'], mode: 'reviewed', extension: true },
  // The creator (or admin) gives this one task a later deadline, with no request needed; a failed task is revived.
  { action: 'extend', label: 'Give more time', from: ['assigned', 'in_progress', 'on_hold', 'failed'], to: 'same', who: ['C', 'S'], mode: 'both', fields: { deadline: 'required', note: 'optional' } },
  {
    action: 'reassign',
    label: 'Reassign',
    from: ['assigned', 'in_progress', 'on_hold', 'failed', 'cancelled'],
    to: 'assigned',
    who: ['C', 'S'],
    mode: 'both',
    fields: { assigneeId: 'required', deadline: 'optional' },
  },
];

/** The actions that close a pending extension request, with a log entry (D15). */
export const CLOSES_EXTENSION: ReadonlySet<TaskAction> = new Set(['approve', 'complete', 'approve_cancel', 'cancel', 'extend']);

export type TaskState = {
  status: TaskStatus;
  createdBy: string | null;
  assigneeId: string | null;
  extensionPending: boolean;
};

/** Who the caller is on this task. */
export function whoOn(task: Pick<TaskState, 'createdBy' | 'assigneeId'>, actorId: string, isAdmin: boolean): Set<Who> {
  const who = new Set<Who>();
  if (task.assigneeId === actorId) who.add('A');
  if (task.createdBy === actorId) who.add('C');
  if (isAdmin) who.add('S');
  return who;
}

export function fieldsOf(rule: TaskRule, who: ReadonlySet<Who>): Fields {
  return typeof rule.fields === 'function' ? rule.fields(who) : (rule.fields ?? {});
}

/** The rules the caller may use on this task right now. */
export function allowedRules(task: TaskState, who: ReadonlySet<Who>): TaskRule[] {
  const self = task.createdBy !== null && task.createdBy === task.assigneeId;
  return TASK_RULES.filter((rule) =>
    rule.from.includes(task.status)
    && (rule.mode === 'both' || (rule.mode === 'self') === self)
    && rule.who.some((role) => who.has(role))
    && (rule.extension === undefined || rule.extension === task.extensionPending));
}

export function ruleFor(action: TaskAction): TaskRule {
  return TASK_RULES.find((rule) => rule.action === action)!;
}
