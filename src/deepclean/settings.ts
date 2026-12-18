import type { Pool, PoolClient } from 'pg';
import { finishWaitingDeepCleans } from './final.js';

/** `settings` keys; not set: on, as admin has not changed them yet. */
export const DC_ADMIN_APPROVAL = 'deepclean_admin_approval';
export const DC_PHOTOS = 'deepclean_photos_required';

export type DeepCleanSettings = {
  /** Admin approves after the cluster manager; off: the cluster manager's approval is final. */
  adminApproval: boolean;
  /** A before and an after photo are needed to submit; off: they are optional. */
  photosRequired: boolean;
};

/** The switch as SQL, read where it is used. */
export const isOn = (key: string) => `(coalesce((select value from settings where key = '${key}'), '') <> 'off')`;

export async function readDeepCleanSettings(client: Pool | PoolClient): Promise<DeepCleanSettings> {
  const result = await client.query<DeepCleanSettings>(
    `select ${isOn(DC_ADMIN_APPROVAL)} as "adminApproval", ${isOn(DC_PHOTOS)} as "photosRequired"`,
  );
  return result.rows[0]!;
}

/** Call in a transaction. */
export async function saveDeepCleanSettings(client: PoolClient, input: DeepCleanSettings): Promise<DeepCleanSettings> {
  if (!input.adminApproval) await finishWaitingDeepCleans(client);
  for (const [key, on] of [[DC_ADMIN_APPROVAL, input.adminApproval], [DC_PHOTOS, input.photosRequired]] as const) {
    await client.query(
      'insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value',
      [key, on ? 'on' : 'off'],
    );
  }
  return readDeepCleanSettings(client);
}
