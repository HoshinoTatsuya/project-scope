import { withinCeiling } from './within-ceiling';

describe('withinCeiling', () => {
  const never = new Promise<never>(() => undefined);

  it('the result and the failure of the work pass through', async () => {
    await expect(withinCeiling(Promise.resolve(7), 1_000)).resolves.toBe(7);
    await expect(withinCeiling(Promise.reject(new Error('own')), 1_000)).rejects.toThrow('own');
  });

  it('rejects at the ceiling, on an abort, and at once when already aborted', async () => {
    await expect(withinCeiling(never, 5)).rejects.toThrow('no answer within 5 ms');
    const controller = new AbortController();
    const waiting = withinCeiling(never, 60_000, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow('interrupted');
    await expect(withinCeiling(never, 60_000, controller.signal)).rejects.toThrow('interrupted');
  });
});
