import type { Pool, PoolClient } from 'pg';

/** Who may host a contest beside admin, who may join one, and whether submitted work needs proof (docs/contests.md). */
export type ContestSettings = {
  /** Cluster managers may create contests for their salons. */
  clusterHost: boolean;
  /** Salon managers may create contests for their salon. */
  managersHost: boolean;
  /** Cluster managers check the work from their salons; off: admin alone, and they only view. */
  clusterCheck: boolean;
  /** Staff may join. */
  staffJoin: boolean;
  /** Salon managers may join product contests; never service ones. */
  managersJoin: boolean;
  proofRequired: boolean;
};

/** `settings` keys, and what each is until admin saves it. */
const KEYS: Record<keyof ContestSettings, { key: string; usual: boolean }> = {
  clusterHost: { key: 'contests_cluster_host', usual: false },
  managersHost: { key: 'contests_managers_host', usual: false },
  clusterCheck: { key: 'contests_cluster_check', usual: true },
  staffJoin: { key: 'contests_staff_join', usual: true },
  managersJoin: { key: 'contests_managers_join', usual: true },
  proofRequired: { key: 'contests_photo_required', usual: true },
};
export const CONTEST_SETTINGS = Object.keys(KEYS) as Array<keyof ContestSettings>;

export async function readContestSettings(client: Pool | PoolClient): Promise<ContestSettings> {
  const found = await client.query<{ key: string; value: string }>('select key, value from settings where key = any($1::text[])', [
    CONTEST_SETTINGS.map((name) => KEYS[name].key),
  ]);
  const saved = new Map(found.rows.map((row) => [row.key, row.value === 'on']));
  return Object.fromEntries(CONTEST_SETTINGS.map((name) => [name, saved.get(KEYS[name].key) ?? KEYS[name].usual])) as ContestSettings;
}

/** People who already joined, and entries already sent in, stay as they are. */
export async function saveContestSettings(client: PoolClient, input: ContestSettings): Promise<void> {
  await client.query(
    `insert into settings (key, value) select * from unnest($1::text[], $2::text[])
     on conflict (key) do update set value = excluded.value`,
    [CONTEST_SETTINGS.map((name) => KEYS[name].key), CONTEST_SETTINGS.map((name) => (input[name] ? 'on' : 'off'))],
  );
}
