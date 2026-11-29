/**
 * Whether `security_invoker` is true in the list of the `WITH (…)` parameters of a
 * view (the statement text, with literals): `security_invoker`,
 * `security_invoker = true|on|yes|1|'true'`. No parameters — false.
 */
export function viewIsInvoker(options: string | undefined): boolean {
  return (options ?? '').split(',').some((option) => {
    const [name, value] = option.split('=').map((part) =>
      part
        .trim()
        .replace(/^'(.*)'$/, '$1')
        .toLowerCase(),
    );
    return (
      name === 'security_invoker' && (value === undefined || /^(?:t|tr|tru|true|y|ye|yes|on|1)$/.test(value))
    );
  });
}
