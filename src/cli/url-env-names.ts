import { ENV_NAME_PATTERN } from '../cli-kit/env-name-pattern.constant';

/**
 * The environment variables whose values are connection secrets for this call: `DATABASE_URL` and the
 * names given with `--url-env` and `--reference-url-env` (read leniently, before the arguments are
 * validated: the scrubber must exist before anything can fail).
 */
export function urlEnvNames(argv: readonly string[]): string[] {
  const names = ['DATABASE_URL'];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? '';
    for (const flag of ['--url-env', '--reference-url-env']) {
      const value =
        argument === flag
          ? argv[index + 1]
          : argument.startsWith(`${flag}=`)
            ? argument.slice(flag.length + 1)
            : undefined;
      if (value !== undefined && ENV_NAME_PATTERN.test(value)) {
        names.push(value);
      }
    }
  }
  return names;
}
