/** Why a connection failed, as `classifyConnectError` names it (also the report's `error.reason`). */
export type ConnectErrorReason =
  | 'dns'
  | 'refused'
  | 'timeout'
  | 'starting-up'
  | 'too-many-connections'
  | 'auth'
  | 'database-missing'
  | 'tls'
  | 'other';
