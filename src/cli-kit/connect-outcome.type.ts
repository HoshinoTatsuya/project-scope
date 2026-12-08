import type { ConnectErrorClass } from './connect-error-class.type';

/** The result of `connectWithDeadline`: the connection, or the last failure with how many attempts were made. */
export type ConnectOutcome<T> =
  | { readonly ok: true; readonly value: T; readonly attempts: number }
  | {
      readonly ok: false;
      readonly error: unknown;
      readonly failure: ConnectErrorClass;
      readonly attempts: number;
      readonly interrupted: boolean;
    };
