/**
 * What a tool prints about its connection: enough to answer "which database did it touch", never
 * the URL, the query string or a password. Host and user are not secrets: the server names them in
 * its own errors (`password authentication failed for user "app"`).
 */
export interface ConnectionDisplay {
  readonly host: string | null;
  readonly port: number | null;
  readonly database: string | null;
  readonly user: string | null;
  /** The environment variable the URL came from, or `pg-env` (the libpq variables). */
  readonly source: string;
}
