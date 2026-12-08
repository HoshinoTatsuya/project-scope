import type { ConnectErrorClass } from './connect-error-class.type';

/**
 * Names the cause of a failed connect, by the error code where there is one (SQLSTATE of the server,
 * the system code of the socket, the TLS code). Transient causes (DNS that appears late in a cluster,
 * a port not listening yet, a server starting up, too many connections, a timeout) are retried;
 * a wrong password, a missing database and a certificate error stop at once: retrying them for a
 * minute only delays the answer.
 */
export function classifyConnectError(error: unknown): ConnectErrorClass {
  const codes: string[] = [];
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const fields = current as Record<string, unknown>;
    if (typeof fields.code === 'string') {
      codes.push(fields.code);
    }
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
    has(
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'CERT_HAS_EXPIRED',
      'ERR_SSL_WRONG_VERSION_NUMBER',
    ) ||
    said(/does not support SSL connections/i)
  ) {
    return {
      reason: 'tls',
      retryable: false,
      hint: 'TLS failed: node-postgres 8 treats sslmode=require as verify-full (the certificate must verify); give the CA (sslrootcert) or use uselibpqcompat=true&sslmode=require for libpq semantics',
    };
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
  if (has('ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH') || said(/timeout/i)) {
    return { reason: 'timeout', retryable: true, hint: 'no answer: a firewall, a security group or a route' };
  }
  return { reason: 'other', retryable: true, hint: null };
}
