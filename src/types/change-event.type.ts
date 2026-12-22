/** What a statement does to the rows of a relation; the names are those of the privileges. */
export type ChangeEvent = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE';
