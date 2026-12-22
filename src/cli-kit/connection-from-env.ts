import { CliUsageError } from './cli-usage.error';
import type { ConnectionSettings } from './connection-settings.type';
import { ENV_NAME_PATTERN } from './env-name-pattern.constant';
import { postgresUrlProblem } from './postgres-url-problem';

/**
 * The connection from the environment only (an argument is visible in the process list and CI logs):
 * - `urlEnv` (default `DATABASE_URL`) names the variable with the URL. Unset or EMPTY is a refusal:
 *   an unset secret in GitHub Actions expands to an empty string, and an empty URL must not fall
 *   through to the driver's defaults (localhost, the OS user);
 * - only `postgres://` and `postgresql://`, the URL must parse, and no `@` after the host part
 *   (`postgresUrlProblem`): without a scheme node-postgres reads `user:password@host/db` as a database
 *   name that holds most of the password, and an unencoded `/` in the password makes the rest of it
 *   the port and the database;
 * - `pgEnv` uses the libpq variables as node-postgres reads them; PGHOST and PGDATABASE must be set.
 * - a URL without a host takes it from `?host=` (a socket directory: `postgres://app@/db?host=/cloudsql/…`), as the
 *   driver does; without both it is refused.
 * `display` is read from the text; `ProjectScopeCliIo.describe` replaces it with what the driver will use.
 * No message carries the value of the variable.
 */
export function connectionFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly urlEnv?: string | undefined; readonly pgEnv?: boolean },
): ConnectionSettings {
  if (options.pgEnv === true) {
    if (options.urlEnv !== undefined) {
      throw new CliUsageError('--pg-env and --url-env exclude each other');
    }
    for (const name of ['PGHOST', 'PGDATABASE']) {
      if ((env[name] ?? '') === '') {
        throw new CliUsageError(
          `--pg-env needs ${name} set and not empty (otherwise the driver silently picks a default)`,
        );
      }
    }
    const port = Number(env.PGPORT ?? '5432');
    return {
      connectionString: undefined,
      display: {
        host: env.PGHOST ?? null,
        port: Number.isInteger(port) ? port : null,
        database: env.PGDATABASE ?? null,
        user: (env.PGUSER ?? '') === '' ? null : (env.PGUSER as string),
        source: 'pg-env',
      },
    };
  }
  const name = options.urlEnv ?? 'DATABASE_URL';
  if (!ENV_NAME_PATTERN.test(name)) {
    throw new CliUsageError(
      '--url-env takes the NAME of an environment variable (letters, digits, underscore), not its value',
    );
  }
  const value = env[name];
  if (value === undefined) {
    throw new CliUsageError(`${name} is not set`);
  }
  if (value.trim() === '') {
    throw new CliUsageError(
      `${name} is empty (an unset secret in GitHub Actions expands to an empty string)`,
    );
  }
  // The URL parser refuses a user without a host; node-postgres takes the host from the query.
  const noHost = /^postgres(?:ql)?:\/\/[^/?#@]*@(?=[/?#]|$)/i;
  if (noHost.test(value) && !/[?&]host=[^&]/.test(value)) {
    throw new CliUsageError(
      `${name} has no host after the "@": name it, or give a socket directory as ?host=/…`,
    );
  }
  const parsable = value.replace(noHost, '$&localhost');
  const problem = postgresUrlProblem(name, parsable);
  if (problem !== null) {
    throw new CliUsageError(problem);
  }
  const url = new URL(parsable);
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const user = url.username === '' ? (env.PGUSER ?? '') : decode(url.username);
  const database = url.pathname.length > 1 ? decode(url.pathname.slice(1)) : user;
  const host = url.searchParams.get('host') ?? (url.hostname === '' ? (env.PGHOST ?? null) : url.hostname);
  return {
    connectionString: value,
    display: {
      host: host === '' ? null : host,
      port: url.port === '' ? 5432 : Number(url.port),
      database: database === '' ? null : database,
      user: user === '' ? null : user,
      source: name,
    },
  };
}
