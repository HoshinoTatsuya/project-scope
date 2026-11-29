/** An SQL statement without comments; `masked` is also without the content of strings and dollar-quoted bodies. */
export interface SqlStatement {
  readonly text: string;
  readonly masked: string;
}
