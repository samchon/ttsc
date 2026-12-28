/**
 * The steady clock of a waiter. Each pause moves it on by `step`, and `look`
 * hears how many looks at the lock came before.
 */
export function createWatchingClock(
  step: () => number,
  look: (looks: number) => void = () => undefined,
) {
  let time = 0;
  let looks = 0;
  return {
    now: (): number => time,
    pause: async (): Promise<void> => {
      look(++looks);
      time += step();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}
