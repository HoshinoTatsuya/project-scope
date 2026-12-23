import type { ForeignKeyDeclaration } from './foreign-key-declaration.type';

/** A foreign key of the migration history as of now. */
export interface KnownForeignKey extends ForeignKeyDeclaration {
  /** Given or generated. */
  readonly name: string;
  /** The migration that added it. */
  readonly file: string;
  /** The server takes it for checked: it is not `NOT VALID` or `NOT ENFORCED`. */
  readonly valid: boolean;
  /**
   * The rows of the table hold it, by the history. A `NOT VALID` key may be held too: it was added when no row could
   * violate it, and the server checks every later write.
   */
  readonly holds: boolean;
}
