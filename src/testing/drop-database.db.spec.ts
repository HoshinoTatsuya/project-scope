import { Client, Pool } from 'pg';

import { dropDatabase } from './drop-database';

const adminUrl = process.env.PG_TEST_URL;
const describeDb = adminUrl ? describe : describe.skip;

const urlOf = (name: string): string => {
  const url = new URL(adminUrl as string);
  url.pathname = `/${name}`;
  return url.toString();
};

const exists = async (admin: Client, name: string): Promise<boolean> => {
  const { rows } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  return rows.length > 0;
};

describeDb('dropDatabase [PG_TEST_URL required]', () => {
  let admin: Client;
  beforeAll(async () => {
    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
  });
  afterAll(async () => {
    await admin.end();
  });

  /**
   * The race window is between the resolve of `pool.end()` and the closing of the sockets, and it is
   * the wider, the more connections are closed at once. A measurement without waiting on
   * Postgres 15, 20 cycles: a pool of 5 gives 0–2 drops, of 10 gives 9–13. Hence a pool
   * of 20: a run without waiting and without a single drop does not happen by chance.
   */
  it('a closed pool and an immediate drop: the server did not terminate a single pool connection (20 cycles)', async () => {
    const terminated: unknown[] = [];
    for (let round = 0; round < 20; round++) {
      const name = `drop_race_${process.pid}_${round}`;
      await admin.query(`CREATE DATABASE ${name}`);
      const pool = new Pool({ connectionString: urlOf(name), max: 20 });
      pool.on('error', (error) => terminated.push(error));
      await Promise.all(Array.from({ length: 20 }, () => pool.query('SELECT pg_sleep(0.005)')));
      // A fixture control: there is something to terminate in the window — the pool held twenty connections.
      expect(pool.totalCount).toBe(20);
      await pool.end();
      await dropDatabase(admin, name);
      expect(await exists(admin, name)).toBe(false);
    }
    // The FATAL message reaches the client later than the answer to DROP.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(terminated).toEqual([]);
  });

  it('a connection that nobody closed does not hold the database: after the wait expires — FORCE', async () => {
    const name = `drop_leak_${process.pid}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const leaked = new Client({ connectionString: urlOf(name) });
    const errors: unknown[] = [];
    leaked.on('error', (error) => errors.push(error));
    await leaked.connect();
    try {
      await dropDatabase(admin, name, 100);
      expect(await exists(admin, name)).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      // Without FORCE the connection would stay open and would not let jest finish.
      await leaked.end().catch(() => undefined);
    }
    // Control: the connection was terminated by the server (57P01), not closed by someone else.
    expect(errors[0]).toMatchObject({ code: '57P01' });
  });
});
