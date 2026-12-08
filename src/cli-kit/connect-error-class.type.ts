import type { ConnectErrorReason } from './connect-error-reason.type';

/** A classified connect failure: retrying helps only for transient reasons. */
export interface ConnectErrorClass {
  readonly reason: ConnectErrorReason;
  readonly retryable: boolean;
  readonly hint: string | null;
}
