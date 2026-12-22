import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Client } from 'pg';

import type { ConnectionSettings } from '../cli-kit/connection-settings.type';
import { createScrubber } from '../cli-kit/create-scrubber';
import { errorText } from '../cli-kit/error-text';
import { secretForms } from '../cli-kit/secret-forms';
import { runProjectScopeCli } from './run-project-scope-cli';
import { urlEnvNames } from './url-env-names';
import { withinCeiling } from './within-ceiling';

/**
 * The process wiring of the bin: environment, streams, files, node-postgres connections, signals.
 * The safety net (an uncaught failure, a process warning such as node-postgres' sslmode notice) prints
 * one scrubbed line: the default handlers would print objects and multi-line texts past the scrubber.
 */
function startProjectScopeCli(): void {
  const argv = process.argv.slice(2);
  const scrub = createScrubber(secretForms(process.env, urlEnvNames(argv), argv));
  process.removeAllListeners('warning');
  process.on('warning', (warning) => {
    process.stderr.write(
      scrub(
        `project-scope: warning: ${warning.name}: ${warning.message.split('\n').join(' ').slice(0, 400)}\n`,
      ),
    );
  });
  const crash = (error: unknown): void => {
    process.stderr.write(
      scrub(`project-scope: internal error: ${errorText(error, argv.includes('--debug'))}\n`),
    );
    process.exit(1);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  // A reader that closed the pipe (`| head -1`) is not a failure of the check: the exit code stays the verdict's.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') {
        crash(error);
      }
    });
  }
  const clientFor = (settings: ConnectionSettings, attemptTimeoutMs: number): Client => {
    // Loaded here, not at the top: policies runs without pg, and check refuses a missing pg first (driverProblem).
    const { Client: PgClient } = require('pg') as typeof import('pg');
    return new PgClient({
      ...(settings.connectionString === undefined ? {} : { connectionString: settings.connectionString }),
      // A name in the URL wins (node-postgres lets the connection string override these fields).
      application_name: process.env.PGAPPNAME ?? 'project-scope-check',
      connectionTimeoutMillis: attemptTimeoutMs,
      keepAlive: true,
    });
  };
  const toolVersion = (
    JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }
  ).version;
  void runProjectScopeCli(argv, {
    env: process.env,
    cwd: process.cwd(),
    toolVersion,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    readFile: (path) => readFileSync(path),
    driverProblem: () => {
      try {
        require.resolve('pg');
        return null;
      } catch {
        return 'the pg package (node-postgres) is not installed where project-scope is: install it next to project-scope (npm i pg); check connects with it, policies does not need it';
      }
    },
    describe: (settings) => {
      try {
        const { host, port, database, user } = clientFor(settings, 0);
        return {
          host,
          port,
          database: database ?? null,
          user: user ?? null,
          source: settings.display.source,
        };
      } catch {
        // An unreadable certificate file, for one: connect() fails on the same error and names it.
        return settings.display;
      }
    },
    connect: async (settings, attemptTimeoutMs, signal) => {
      const client = clientFor(settings, attemptTimeoutMs);
      const destroy = (): void => {
        (
          client as unknown as { connection?: { stream?: { destroy(): void } } }
        ).connection?.stream?.destroy();
      };
      // A connection terminated by the server after the check must not crash the tool.
      client.on('error', () => undefined);
      const connecting = client.connect();
      try {
        await withinCeiling(connecting, attemptTimeoutMs + 1_000, signal);
      } catch (error) {
        connecting.catch(() => undefined);
        destroy();
        throw error;
      }
      return {
        session: { query: (text, values) => client.query(text, [...values]) },
        close: () => client.end(),
        destroy,
      };
    },
    onSignal: (handler) => {
      process.on('SIGINT', handler);
      process.on('SIGTERM', handler);
      return () => {
        process.off('SIGINT', handler);
        process.off('SIGTERM', handler);
      };
    },
    now: () => new Date(),
  }).then((code) => {
    process.exitCode = code;
    // A socket the server keeps open must not hold the process — once the verdict is written: a slow reader of the
    // pipe (psql waiting for a lock, a pager) gets the whole document first. A closed one ends the wait with an error.
    const pending = [process.stdout, process.stderr].map(
      (stream) => new Promise((resolve) => (stream.destroyed ? resolve(null) : stream.write('', resolve))),
    );
    void Promise.all(pending).then(() => setTimeout(() => process.exit(code), 3_000).unref());
  }, crash);
}

startProjectScopeCli();
