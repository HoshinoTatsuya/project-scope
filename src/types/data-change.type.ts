/** How a statement changes rows. `MERGE`: any of the three, `INSERT … ON CONFLICT DO UPDATE` included. */
export type DataChange = 'INSERT' | 'UPDATE' | 'DELETE' | 'MERGE';
