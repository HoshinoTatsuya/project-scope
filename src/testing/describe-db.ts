import { PG_TEST_URL } from './pg-test-url';

/** Without the address the suite is skipped, and jest-assert-no-skipped fails the run. */
export const describeDb = PG_TEST_URL ? describe : describe.skip;
