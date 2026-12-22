import type { ConnectErrorClass } from './connect-error-class.type';

/**
 * Names the cause of a failed connect, by the error code where there is one (SQLSTATE of the server,
 * the system code of the socket, the TLS code). Transient causes (DNS that appears late in a cluster,
 * a port not listening yet, a server starting up, too many connections, a timeout) are retried;
 * a wrong or missing password, a missing database, a certificate error and a setting that cannot work (an unreadable
 * certificate file, a port out of range) stop at once: retrying them for a minute only delays the answer.
 */
export function classifyConnectError(error: unknown): ConnectErrorClass {
  const codes: string[] = [];
  const messages: string[] = [];
  let file = false;
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const fields = current as Record<string, unknown>;
    if (typeof fields.code === 'string') {
      codes.push(fields.code);
    }
    // A file of the connection settings; `connect` is a Unix socket the server has not created yet.
    file ||= (fields.code === 'ENOENT' || fields.code === 'EACCES') && fields.syscall !== 'connect';
    if (typeof fields.message === 'string') {
      messages.push(fields.message);
    }
    if (Array.isArray(fields.errors)) {
      for (const inner of fields.errors as unknown[]) {
        const code =
          typeof inner === 'object' && inner !== null ? (inner as Record<string, unknown>).code : null;
        if (typeof code === 'string') {
          codes.push(code);
        }
      }
    }
    current = fields.cause;
  }
  const has = (...wanted: string[]): boolean => codes.some((code) => wanted.includes(code));
  const said = (pattern: RegExp): boolean => messages.some((message) => pattern.test(message));
  if (said(/client password must be/i)) {
    return {
      reason: 'auth',
      retryable: false,
      hint: 'the server asks for a password and none was given: PGPASSWORD is unset or empty (an unset secret in CI expands to an empty string)',
    };
  }
  if (has('42501')) {
    return { reason: 'auth', retryable: false, hint: 'the user has no CONNECT privilege on this database' };
  }
  if (has('28P01', '28000')) {
    return {
      reason: 'auth',
      retryable: false,
      hint: 'wrong password, or no pg_hba.conf entry for this user and host',
    };
  }
  if (has('3D000')) {
    return {
      reason: 'database-missing',
      retryable: false,
      hint: 'the database does not exist on this server',
    };
  }
  if (
    // The families of Node.js: X.509 verification, OpenSSL and node:tls errors.
    codes.some((code) =>
      /^(?:CERT_|UNABLE_TO_|ERR_SSL_|ERR_TLS_|ERR_OSSL_|DEPTH_ZERO_|SELF_SIGNED_|HOSTNAME_MISMATCH$|INVALID_CA$|EPROTO$)/.test(
        code,
      ),
    ) ||
    said(/does not support SSL connections/i)
  ) {
    return {
      reason: 'tls',
      retryable: false,
      hint: 'TLS failed: node-postgres 8 treats sslmode=require as verify-full (the certificate must verify); give the CA (sslrootcert) or use uselibpqcompat=true&sslmode=require for libpq semantics',
    };
  }
  if (file) {
    return {
      reason: 'tls',
      retryable: false,
      hint: 'a file named in the connection settings (sslrootcert, sslcert, sslkey) cannot be read',
    };
  }
  if (has('ERR_SOCKET_BAD_PORT')) {
    return { reason: 'other', retryable: false, hint: 'the port is not between 0 and 65535' };
  }
  if (has('57P03')) {
    return { reason: 'starting-up', retryable: true, hint: null };
  }
  if (has('53300')) {
    return { reason: 'too-many-connections', retryable: true, hint: null };
  }
  if (has('ENOTFOUND', 'EAI_AGAIN')) {
    return { reason: 'dns', retryable: true, hint: 'the host name does not resolve' };
  }
  if (has('ECONNREFUSED')) {
    return { reason: 'refused', retryable: true, hint: 'nothing listens on this host and port' };
  }
  if (has('ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH') || said(/timeout|no answer within/i)) {
    return { reason: 'timeout', retryable: true, hint: 'no answer: a firewall, a security group or a route' };
  }
  return { reason: 'other', retryable: true, hint: null };
}
