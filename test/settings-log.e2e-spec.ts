import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API, createTestContext, login, ORIGIN, sessionCookie, type TestContext } from './harness.js';

type Row = {
  id: string;
  action: string;
  actorName: string;
  subjectName: string | null;
  subjectRole: string | null;
  fromSalon: string | null;
  toSalon: string | null;
  changes: Array<{ field: string; from?: string; to?: string }>;
  byMe: boolean;
  aboutMe: boolean;
};

const names = { st1: 'Nisha Babu', st3: 'Reshma Ali', m4: 'Meera Pillai', sneha: 'Sneha Varghese' };

let ctx: TestContext;
let admin: string;
let rahul: string; // cluster c1: s1, s2, s3
let divya: string; // cluster c2: s4, s5
let anjali: string; // manager of s1
let fathima: string; // manager of s2
let nisha: string; // staff st1 of s1

const signIn = async (username: string, password: string) =>
  sessionCookie(
    await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username, password }).expect(200),
  );
const send = (method: 'post' | 'patch' | 'delete', path: string, cookie: string, body: object = {}) =>
  ctx.http()[method](API + path).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
const logs = async (cookie: string, query = '') => {
  const res = await ctx.http().get(`${API}/settings/logs${query}`).set('Cookie', cookie).expect(200);
  return res.body.data as { items: Row[]; nextBefore: string | null };
};
const seen = async (cookie: string) => (await logs(cookie)).items;
/** "action subject: from > to", oldest first. */
const brief = async (cookie: string) =>
  (await seen(cookie)).reverse().map((row) => {
    const move = row.fromSalon || row.toSalon ? `: ${row.fromSalon ?? '-'} > ${row.toSalon ?? '-'}` : '';
    return `${row.action} ${row.subjectName ?? row.actorName}${move}`;
  });

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx, 'admin');
  rahul = await login(ctx, 'rahul');
  divya = await signIn('divya', 'Divya@1234');
  anjali = await login(ctx, 'anjali');
  fathima = await login(ctx, 'fathima');
  nisha = await login(ctx, 'nisha');
});
afterAll(async () => {
  await ctx?.close();
});
beforeEach(async () => {
  await ctx.db.query('delete from settings_log');
  await ctx.db.query(`update users set role = 'staff', active = true, salon_id = 's' || substr(id, 3) where id in ('st1','st2','st3','st4','st5')`);
  await ctx.db.query(`update salons set manager_id = null where id in ('s1','s2','s3','s4','s5')`);
  await ctx.db.query(`update salons set manager_id = 'm' || substr(id, 2), archived = false,
    cluster_id = case when id in ('s1','s2','s3') then 'c1' else 'c2' end where id in ('s1','s2','s3','s4','s5')`);
});

describe('BR-41 what is recorded', () => {
  it('signing in and out, but not a failed sign-in', async () => {
    await ctx.http().post(`${API}/auth/login`).set('Origin', ORIGIN).send({ username: 'reshma', password: 'nope' }).expect(401);
    const cookie = await signIn('reshma', 'Reshma@1234');
    await send('post', '/auth/logout', cookie).expect(200);
    expect(await brief(admin)).toEqual([`signed_in ${names.st3}`, `signed_out ${names.st3}`]);
  });

  it('creating and editing, with the changed fields but no contact values', async () => {
    const created = await send('post', '/users', anjali, { name: 'Log One', role: 'staff', username: 'logone', password: 'Staff@1234' }).expect(201);
    await send('patch', `/users/${created.body.data.id}`, anjali, { name: 'Log Two', email: 'secret@example.com', phone: '123' }).expect(200);
    const [edited, made] = await seen(admin);
    expect(made).toMatchObject({ action: 'user_created', actorName: 'Anjali Krishnan', subjectName: 'Log One', toSalon: 'Edappally' });
    expect(edited).toMatchObject({ action: 'user_edited', subjectName: 'Log Two' });
    expect(edited!.changes).toEqual([{ field: 'name', from: 'Log One', to: 'Log Two' }, { field: 'email' }, { field: 'phone' }]);
  });

  it('activating, deactivating and password changes are entries of their own', async () => {
    await send('patch', '/users/st2/active', admin, { active: false }).expect(200);
    await send('patch', '/users/st2/active', admin, { active: false }).expect(200); // already off
    await send('patch', '/users/st2/active', admin, { active: true }).expect(200);
    await send('patch', '/users/st2/password', admin, { password: 'Hidden@9876' }).expect(200);
    expect((await seen(admin)).map((row) => row.action)).toEqual(['password_changed', 'user_activated', 'user_deactivated']);
    const raw = JSON.stringify((await ctx.db.query('select * from settings_log')).rows);
    expect(raw).not.toContain('Hidden@9876');
    expect(raw).not.toContain('$2');
  });

  it('nothing for a save that changes nothing or is refused', async () => {
    await send('patch', '/users/st1', admin, {}).expect(200);
    await send('patch', '/salons/s1', admin, { name: 'Edappally' }).expect(200);
    await send('patch', '/users/st1', admin, { username: 'anjali' }).expect(409);
    await send('patch', '/users/st2', anjali, { name: 'X' }).expect(403);
    await send('patch', '/salons/s1', admin, { code: 'KKD' }).expect(409);
    await send('patch', '/salons/s1', admin, { managerId: 'm2', clusterId: 'nobody' }).expect(400);
    expect(await seen(admin)).toEqual([]);
  });

  it('salon create, edit, assignments and delete', async () => {
    const made = await send('post', '/salons', admin, { name: 'Log Salon', code: 'LOG', location: 'Kochi', managerId: 'm6', clusterId: 'c1' }).expect(201);
    const id = made.body.data.id as string;
    await send('patch', `/salons/${id}`, admin, { location: 'Aluva', clusterId: 'c2' }).expect(200);
    await ctx.db.query('update users set salon_id = $1 where id = $2', [id, 'st3']);
    await send('delete', `/salons/${id}`, admin).expect(200);
    const m6 = names.sneha;
    expect(await brief(admin)).toEqual([
      'salon_created Log Salon',
      `salon_assigned ${m6}: - > Log Salon`,
      'salon_assigned Rahul Menon: - > Log Salon',
      'salon_edited Log Salon',
      'salon_assigned Rahul Menon: Log Salon > -',
      'salon_assigned Divya Nair: - > Log Salon',
      'salon_deleted Log Salon',
      `salon_assigned ${m6}: Log Salon > -`,
      'salon_assigned Divya Nair: Log Salon > -',
      `salon_assigned ${names.st3}: Log Salon > -`,
    ]);
  });

  it('a role change that frees salons', async () => {
    await send('patch', '/users/m1', admin, { role: 'cluster' }).expect(200);
    expect(await brief(admin)).toEqual(['user_edited Anjali Krishnan', 'salon_assigned Anjali Krishnan: Edappally > -']);
    await send('patch', '/users/m1', admin, { role: 'manager' }).expect(200);
  });
});

describe('BR-41 who sees what', () => {
  it('admin everything; each manager their own people; staff only themselves', async () => {
    await login(ctx, 'nisha');
    await login(ctx, 'anjali');
    await login(ctx, 'rahul');
    await login(ctx, 'meera');
    await login(ctx, 'admin');
    const who = async (cookie: string) => (await seen(cookie)).map((row) => row.actorName.split(' ')[0]).sort();
    expect(await who(admin)).toEqual(['Anjali', 'Head', 'Meera', 'Nisha', 'Rahul']);
    expect(await who(rahul)).toEqual(['Anjali', 'Nisha', 'Rahul']);
    expect(await who(divya)).toEqual(['Meera']);
    expect(await who(anjali)).toEqual(['Anjali', 'Nisha']);
    expect(await who(fathima)).toEqual([]);
    expect(await who(nisha)).toEqual(['Nisha']);
  });

  it('a password change is seen by the person, whoever did it, and nobody below', async () => {
    await send('patch', '/users/m1/password', admin, { password: 'Anjali@1234' }).expect(200);
    anjali = await login(ctx, 'anjali');
    expect((await seen(anjali)).find((row) => row.action === 'password_changed')).toMatchObject({ aboutMe: true, byMe: false, actorName: 'Head Office Admin' });
    expect((await brief(rahul)).filter((line) => line.startsWith('password'))).toEqual([]);

    await send('patch', '/users/st1/password', anjali, { password: 'Nisha@1234' }).expect(200);
    nisha = await login(ctx, 'nisha');
    expect((await seen(nisha)).map((row) => row.action)).toEqual(['signed_in', 'password_changed']);
    expect((await brief(rahul)).filter((line) => line.startsWith('password'))).toEqual([`password_changed ${names.st1}`]);
    expect((await brief(fathima))).toEqual([]);
  });

  it('an edit is seen by the person and the managers they had then, and nobody else', async () => {
    const edit = [`user_edited ${names.st1}`];
    await send('patch', '/users/st1', admin, { phone: '11' }).expect(200);
    expect((await seen(nisha))[0]).toMatchObject({ action: 'user_edited', aboutMe: true, byMe: false });
    expect(await brief(anjali)).toEqual(edit);
    expect(await brief(rahul)).toEqual(edit);
    expect(await brief(fathima)).toEqual([]);
    expect(await brief(divya)).toEqual([]);

    await send('patch', '/users/st1', rahul, { salonId: 's2', phone: '12' }).expect(200);
    expect((await brief(anjali)).filter((line) => line.startsWith('user_edited'))).toHaveLength(2);
    expect((await brief(fathima)).filter((line) => line.startsWith('user_edited'))).toEqual([]);
  });

  it("an edit of a salon manager is seen by them and their cluster manager, not their staff", async () => {
    await send('patch', '/users/m1', admin, { phone: '21' }).expect(200);
    const edit = ['user_edited Anjali Krishnan'];
    expect(await brief(anjali)).toEqual(edit);
    expect(await brief(rahul)).toEqual(edit);
    expect(await brief(nisha)).toEqual([]);
    expect(await brief(divya)).toEqual([]);
  });

  it('activating and deactivating are seen by the person and the managers they had then', async () => {
    const active = async (id: string, on: boolean) => send('patch', `/users/${id}/active`, admin, { active: on }).expect(200);
    await active('st1', false);
    const off = `user_deactivated ${names.st1}`;
    expect(await brief(anjali)).toEqual([off]);
    expect(await brief(rahul)).toEqual([off]);
    await active('st1', true);
    nisha = await login(ctx, 'nisha');
    expect((await seen(nisha)).map((row) => [row.action, row.aboutMe])).toEqual([
      ['signed_in', false], ['user_activated', true], ['user_deactivated', true],
    ]);
    for (const other of [fathima, divya]) expect(await brief(other)).toEqual([]);

    await ctx.db.query('delete from settings_log');
    await active('m1', false);
    await active('m1', true);
    anjali = await login(ctx, 'anjali');
    const both = ['user_deactivated Anjali Krishnan', 'user_activated Anjali Krishnan', 'signed_in Anjali Krishnan'];
    expect(await brief(anjali)).toEqual(both);
    expect(await brief(rahul)).toEqual(both);
    for (const other of [nisha, divya]) expect(await brief(other)).toEqual([]);

    await ctx.db.query('delete from settings_log');
    await active('c1', false);
    await active('c1', true);
    rahul = await login(ctx, 'rahul');
    expect(await brief(rahul)).toEqual(['user_deactivated Rahul Menon', 'user_activated Rahul Menon', 'signed_in Rahul Menon']);
    for (const other of [anjali, nisha, divya]) expect(await brief(other)).toEqual([]);
  });

  it('creating and moving are seen by the person too', async () => {
    await send('post', '/users', admin, { name: 'Log Own', role: 'staff', username: 'logown', password: 'Staff@1234', salonId: 's1' }).expect(201);
    const own = await signIn('logown', 'Staff@1234');
    const id = (await ctx.db.query<{ id: string }>("select id from users where username = 'logown'")).rows[0]!.id;
    await send('patch', `/users/${id}`, rahul, { salonId: 's2' }).expect(200);
    const rows = await seen(own);
    expect(rows.map((row) => [row.action, row.aboutMe])).toEqual([['salon_assigned', true], ['signed_in', false], ['user_created', true]]);
    expect((await brief(anjali))[0]).toBe('user_created Log Own: - > Edappally');
    expect((await brief(rahul))[0]).toBe('user_created Log Own: - > Edappally');
    expect(await brief(divya)).toEqual([]);
  });

  it('a manager and a cluster manager see themselves assigned', async () => {
    await send('patch', '/salons/s1', admin, { clusterId: 'c2', managerId: 'm6' }).expect(200);
    const line = 'salon_assigned Anjali Krishnan: Edappally > -';
    expect(await brief(anjali)).toEqual([line]);
    expect(await brief(rahul)).toEqual(['salon_assigned Rahul Menon: Edappally > -']);
    expect(await brief(divya)).toContain('salon_assigned Divya Nair: - > Edappally');
  });

  it('a promotion is still seen by the manager they had', async () => {
    await send('patch', '/users/st1', admin, { role: 'manager' }).expect(200);
    expect(await brief(anjali)).toEqual([`user_edited ${names.st1}`, `salon_assigned ${names.st1}: Edappally > -`]);
    await send('patch', '/users/st1', admin, { role: 'staff' }).expect(200);
  });
});

describe('BR-41 moves', () => {
  it('a moved staff member ends in the old salon and starts in the new one', async () => {
    await login(ctx, 'nisha'); // in Edappally
    await send('patch', '/users/st1', rahul, { salonId: 's2' }).expect(200);
    await login(ctx, 'nisha'); // in Kakkanad
    const move = `salon_assigned ${names.st1}: Edappally > Kakkanad`;
    expect(await brief(anjali)).toEqual([`signed_in ${names.st1}`, move]);
    expect(await brief(fathima)).toEqual([move, `signed_in ${names.st1}`]);

    await send('patch', '/users/st1', rahul, { salonId: 's1' }).expect(200);
    await login(ctx, 'nisha');
    const back = `salon_assigned ${names.st1}: Kakkanad > Edappally`;
    expect(await brief(anjali)).toEqual([`signed_in ${names.st1}`, move, back, `signed_in ${names.st1}`]);
    expect(await brief(fathima)).toEqual([move, `signed_in ${names.st1}`, back]);
  });

  it('a manager moved between clusters, displaced by BR-02, shows to both cluster managers', async () => {
    await login(ctx, 'anjali');
    await send('patch', '/salons/s4', admin, { managerId: 'm1' }).expect(200);
    await login(ctx, 'anjali');
    const move = 'salon_assigned Anjali Krishnan: Edappally > Kowdiar';
    expect(await brief(rahul)).toEqual(['signed_in Anjali Krishnan', move]);
    expect(await brief(divya)).toEqual([`salon_assigned ${names.m4}: Kowdiar > -`, move, 'signed_in Anjali Krishnan']);
  });

  it('the log stays with the salon for a replacement manager, except their predecessor\'s own actions', async () => {
    await login(ctx, 'nisha');
    await login(ctx, 'anjali');
    await ctx.db.query(`update salons set manager_id = null where id = 's2'`);
    await ctx.db.query(`update salons set manager_id = 'm2' where id = 's1'`);
    expect(await brief(fathima)).toEqual([`signed_in ${names.st1}`]);
    expect(await brief(anjali)).toEqual(['signed_in Anjali Krishnan']);
    await ctx.db.query(`update salons set cluster_id = 'c2' where id = 's1'`);
    expect(await brief(divya)).toEqual([`signed_in ${names.st1}`, 'signed_in Anjali Krishnan']);
    expect(await brief(rahul)).toEqual([]);
  });
});

describe('GET /settings/logs', () => {
  it('pages newest first without repeats', async () => {
    for (let i = 0; i < 5; i += 1) await send('patch', '/users/st1', admin, { phone: `p${i}` }).expect(200);
    const first = await logs(admin, '?limit=2');
    const second = await logs(admin, `?limit=2&before=${first.nextBefore}`);
    const third = await logs(admin, `?limit=2&before=${second.nextBefore}`);
    const ids = [first, second, third].flatMap((page) => page.items.map((row) => Number(row.id)));
    expect(new Set(ids).size).toBe(5);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect(third.nextBefore).toBeNull();
  });

  it.each(['limit=0', 'limit=101', 'limit=x', 'before=x', 'before=-1', 'role=admin'])('refuses ?%s', async (query) => {
    await ctx.http().get(`${API}/settings/logs?${query}`).set('Cookie', nisha).expect(400);
  });

  it('takes at most 3 statements', async () => {
    ctx.queries.reset();
    await logs(rahul);
    expect(ctx.queries.count).toBeLessThanOrEqual(3);
  });
});
