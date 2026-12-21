import { HttpException, HttpStatus } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { ErrorCodes } from '../common/codes.js';
import { finishWaitingDeepCleans } from './final.js';

/** `settings` keys; not set: on, as admin has not changed them yet. */
export const DC_ADMIN_APPROVAL = 'deepclean_admin_approval';
export const DC_CLUSTER_APPROVAL = 'deepclean_cluster_approval';
export const DC_PHOTOS = 'deepclean_photos_required';

export type DeepCleanSettings = {
  /** Admin approves after the cluster manager; off: the cluster manager's approval is final. */
  adminApproval: boolean;
  /** Off: cluster managers only view, and admin approves alone. One of the two is always on. */
  clusterApproval: boolean;
  /** A before and an after photo are needed to submit; off: they are optional. */
  photosRequired: boolean;
};

/** The switch as SQL, read where it is used. */
export const isOn = (key: string) => `(coalesce((select value from settings where key = '${key}'), '') <> 'off')`;

export async function readDeepCleanSettings(client: Pool | PoolClient): Promise<DeepCleanSettings> {
  const result = await client.query<DeepCleanSettings>(
    `select ${isOn(DC_ADMIN_APPROVAL)} as "adminApproval", ${isOn(DC_CLUSTER_APPROVAL)} as "clusterApproval", ${isOn(DC_PHOTOS)} as "photosRequired"`,
  );
  return result.rows[0]!;
}

/** Call in a transaction. `clusterApproval` left out: as saved. */
export async function saveDeepCleanSettings(
  client: PoolClient,
  sent: Omit<DeepCleanSettings, 'clusterApproval'> & { clusterApproval?: boolean },
): Promise<DeepCleanSettings> {
  const input = { ...sent, clusterApproval: sent.clusterApproval ?? (await readDeepCleanSettings(client)).clusterApproval };
  if (!input.adminApproval && !input.clusterApproval) {
    const message = 'Keep at least one approval on: the cluster manager or admin.';
    throw new HttpException({ code: ErrorCodes.VALIDATION, message }, HttpStatus.BAD_REQUEST);
  }
  if (!input.adminApproval) await finishWaitingDeepCleans(client);
  const switches = [
    [DC_ADMIN_APPROVAL, input.adminApproval],
    [DC_CLUSTER_APPROVAL, input.clusterApproval],
    [DC_PHOTOS, input.photosRequired],
  ] as const;
  for (const [key, on] of switches) {
    await client.query(
      'insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value',
      [key, on ? 'on' : 'off'],
    );
  }
  return readDeepCleanSettings(client);
}
