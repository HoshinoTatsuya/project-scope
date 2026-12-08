import { CliUsageError } from './cli-usage.error';
import type { ConnectionSettings } from './connection-settings.type';
import { ENV_NAME_PATTERN } from './env-name-pattern.constant';

/**
 * The connection from the environment only (an argument is visible in the process list and CI logs):
 * - `urlEnv` (default `DATABASE_URL`) names the variable with the URL. Unset or EMPTY is a refusal:
 *   an unset secret in GitHub Actions expands to an empty string, and an empty URL must not fall
 *   through to the driver's defaults (localhost, the OS user);
 * - only `postgres://` and `postgresql://`, and the URL must parse: without a scheme node-postgres
 *   reads `user:password@host/db` as a database name that holds most of the password;
 * - `pgEnv` uses the libpq variables as node-postgres reads them; PGHOST and PGDATABASE must be set.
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
  if (!/^postgres(?:ql)?:\/\//i.test(value)) {
    throw new CliUsageError(`${name} must start with postgres:// or postgresql://`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    // The error object holds the input (`error.input`): it is not printed, not even as a cause.
    throw new CliUsageError(
      `${name} is not a valid URL; percent-encode reserved characters of the password (encodeURIComponent)`,
    );
  }
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const user = url.username === '' ? (env.PGUSER ?? '') : decode(url.username);
  const database = url.pathname.length > 1 ? decode(url.pathname.slice(1)) : user;
  const host = url.hostname === '' ? (url.searchParams.get('host') ?? env.PGHOST ?? null) : url.hostname;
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
