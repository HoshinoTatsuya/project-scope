import type { CliArgsSpec } from '../cli-kit/cli-args-spec.type';

/** The flags of `project-scope check` (names without dashes). */
export const CHECK_FLAGS: CliArgsSpec = Object.freeze({
  strings: Object.freeze([
    'config',
    'setting',
    'column',
    'column-type',
    'maintenance-role',
    'url-env',
    'reference-url-env',
    'connect-timeout-ms',
    'timeout-ms',
    'format',
    'json-file',
    'sarif-file',
    'source-root',
    'log-format',
  ]),
  lists: Object.freeze(['table']),
  flags: Object.freeze(['pg-env', 'debug', 'help', 'json', 'fail-on-warnings']),
  maxPositionals: 1,
});
