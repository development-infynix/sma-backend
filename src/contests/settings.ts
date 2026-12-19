import type { Pool, PoolClient } from 'pg';

/** Who may send in work, and what it must carry (docs/contests.md). */
export type ContestSettings = {
  /** A salon manager may send in work for their own staff. */
  managersSubmit: boolean;
  /** A cluster manager may send in work for anyone who takes part in their cluster. */
  clusterSubmit: boolean;
  photoRequired: boolean;
  billRequired: boolean;
};

/** `settings` keys, and what each is until admin saves it. */
const KEYS: Record<keyof ContestSettings, { key: string; usual: boolean }> = {
  managersSubmit: { key: 'contests_managers_submit', usual: false },
  clusterSubmit: { key: 'contests_cluster_submit', usual: false },
  photoRequired: { key: 'contests_photo_required', usual: true },
  billRequired: { key: 'contests_bill_required', usual: true },
};
export const CONTEST_SETTINGS = Object.keys(KEYS) as Array<keyof ContestSettings>;

export async function readContestSettings(client: Pool | PoolClient): Promise<ContestSettings> {
  const found = await client.query<{ key: string; value: string }>('select key, value from settings where key = any($1::text[])', [
    CONTEST_SETTINGS.map((name) => KEYS[name].key),
  ]);
  const saved = new Map(found.rows.map((row) => [row.key, row.value === 'on']));
  return Object.fromEntries(CONTEST_SETTINGS.map((name) => [name, saved.get(KEYS[name].key) ?? KEYS[name].usual])) as ContestSettings;
}

/** Entries already sent in stay as they are. */
export async function saveContestSettings(client: PoolClient, input: ContestSettings): Promise<void> {
  await client.query(
    `insert into settings (key, value) select * from unnest($1::text[], $2::text[])
     on conflict (key) do update set value = excluded.value`,
    [CONTEST_SETTINGS.map((name) => KEYS[name].key), CONTEST_SETTINGS.map((name) => (input[name] ? 'on' : 'off'))],
  );
}
