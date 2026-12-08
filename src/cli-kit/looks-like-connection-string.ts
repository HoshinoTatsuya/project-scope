/**
 * An argument that looks like a connection string: a URL (`://`), `user:password@host` without a
 * scheme, or a keyword DSN with `password=`. Such an argument is refused WITHOUT echoing it: the
 * process list and CI logs show arguments. A Windows path (`C:\dir@x`) is not caught: the part after
 * the colon of a `user:password@` form has no slash or backslash.
 */
export function looksLikeConnectionString(argument: string): boolean {
  return (
    argument.includes('://') ||
    /^[^\s/\\:@]+:[^\s/\\@]*@/.test(argument) ||
    /(?:^|\s)(?:password|sslpassword)\s*=/i.test(argument)
  );
}
