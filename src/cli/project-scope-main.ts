import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createScrubber } from '../cli-kit/create-scrubber';
import { errorText } from '../cli-kit/error-text';
import { secretForms } from '../cli-kit/secret-forms';
import { runProjectScopeCli } from './run-project-scope-cli';
import { urlEnvNames } from './url-env-names';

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
    connect: async (settings, attemptTimeoutMs) => {
      // Loaded here, not at the top: policies runs without pg, and check refuses a missing pg first (driverProblem).
      const { Client } = require('pg') as typeof import('pg');
      const client = new Client({
        ...(settings.connectionString === undefined ? {} : { connectionString: settings.connectionString }),
        // A name in the URL wins (node-postgres lets the connection string override these fields).
        application_name: process.env.PGAPPNAME ?? 'project-scope-check',
        connectionTimeoutMillis: attemptTimeoutMs,
        keepAlive: true,
      });
      // A connection terminated by the server after the check must not crash the tool.
      client.on('error', () => undefined);
      try {
        await client.connect();
      } catch (error) {
        await client.end().catch(() => undefined);
        throw error;
      }
      return {
        session: { query: (text, values) => client.query(text, [...values]) },
        close: () => client.end(),
        destroy: () => {
          (
            client as unknown as { connection?: { stream?: { destroy(): void } } }
          ).connection?.stream?.destroy();
        },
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
    // A socket the server keeps open must not hold the process: the verdict is already written.
    setTimeout(() => process.exit(code), 3_000).unref();
  }, crash);
}

startProjectScopeCli();
