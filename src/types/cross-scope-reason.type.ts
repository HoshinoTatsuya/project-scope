/** Why a maintenance work needs all scopes: it goes into a transaction parameter for auditing. */
export interface CrossScopeReason {
  readonly reason: string;
}
