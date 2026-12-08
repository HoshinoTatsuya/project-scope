/**
 * Every form in which a secret of the connection may reach an output: for each URL variable
 * `names` the whole value, the password as written, as WHATWG `URL` normalises it, percent-decoded and
 * re-encoded, the `password` and `sslpassword` query values in the same forms; `PGPASSWORD`. Each
 * form also JSON-escaped (a report is JSON). Empty strings are left out: an empty "secret" matches
 * everywhere. Longest first, so a longer form is replaced before a shorter one inside it.
 */
export function secretForms(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
): string[] {
  const forms = new Set<string>();
  const addVariants = (value: string | null | undefined): void => {
    if (value === null || value === undefined || value === '') {
      return;
    }
    const variants = [value];
    try {
      variants.push(decodeURIComponent(value));
    } catch {
      // not percent-encoded: the raw form is enough
    }
    for (const variant of [...variants]) {
      variants.push(encodeURIComponent(variant));
    }
    for (const variant of variants) {
      if (variant !== '') {
        forms.add(variant);
        forms.add(JSON.stringify(variant).slice(1, -1));
      }
    }
  };
  for (const name of new Set(names)) {
    const value = env[name];
    if (value === undefined || value === '') {
      continue;
    }
    addVariants(value);
    // The password as written: the user information ends at the LAST @ of the authority.
    const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(value)?.[1] ?? '';
    const at = authority.lastIndexOf('@');
    if (at !== -1) {
      const userinfo = authority.slice(0, at);
      const colon = userinfo.indexOf(':');
      if (colon !== -1) {
        addVariants(userinfo.slice(colon + 1));
      }
    }
    try {
      const url = new URL(value);
      addVariants(url.password);
      for (const key of ['password', 'sslpassword']) {
        for (const query of url.searchParams.getAll(key)) {
          addVariants(query);
        }
      }
      const raw = /[?&](?:password|sslpassword)=([^&#]*)/gi;
      for (const match of value.matchAll(raw)) {
        addVariants(match[1]);
      }
    } catch {
      // An unparsable URL is refused before connecting; its raw forms are already in the set.
    }
  }
  addVariants(env.PGPASSWORD);
  return [...forms].sort((a, b) => b.length - a.length);
}
