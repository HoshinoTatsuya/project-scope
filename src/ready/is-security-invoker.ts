/**
 * The value of `security_invoker` from the view parameters — whether it is true the way
 * the server understands it (`parse_bool`: true/on/yes/1 and unambiguous prefixes of
 * true and yes, case-insensitive). Empty means the parameter is not set, that is false.
 */
export function isSecurityInvoker(value: string): boolean {
  return /^(?:t|tr|tru|true|y|ye|yes|on|1)$/i.test(value.trim());
}
