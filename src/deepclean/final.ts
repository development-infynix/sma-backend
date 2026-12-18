import type { PoolClient } from 'pg';
import { awardDeepCleanPoints } from '../points/applications.js';

/**
 * Admin approval switched off in the deep clean settings: deep cleans waiting for admin are done with the cluster manager's approval,
 * and give their points now, as salon days do. Call inside that change's transaction.
 */
export async function finishWaitingDeepCleans(client: PoolClient): Promise<void> {
  const waiting = `exists (select 1 from deep_clean_approvals c where c.deep_clean_id = d.id and c.level = 'cluster' and not c.final)
    and not exists (select 1 from deep_clean_approvals a where a.deep_clean_id = d.id and a.level = 'admin')`;
  // Locked first, so admin deciding one right now is seen below.
  await client.query(`select 1 from deep_cleans d where ${waiting} order by d.id for update of d`);
  const done = await client.query<{ id: string }>(
    `update deep_clean_approvals x set final = true
     from deep_cleans d where d.id = x.deep_clean_id and x.level = 'cluster' and ${waiting} returning d.id`,
  );
  for (const { id } of done.rows) await awardDeepCleanPoints(client, id);
}
