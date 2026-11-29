/** A promise rejection → the rejection itself; a success is a check error. */
export const rejectionOf = async (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => {
      throw new Error('a rejection was expected');
    },
    (error: unknown) => error,
  );
