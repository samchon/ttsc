/**
 * Wait until the observer waves already owed have run.
 *
 * The observer checks an event in a zero-delay timer. Node runs timers of one
 * delay in the order they were set, so a zero-delay wait set after the event
 * ends after its wave. A longer wait belongs to another list, which a stalled
 * process can serve first.
 *
 * Each further turn covers one wave that the previous wave scheduled. A wave of
 * more than 64 inputs takes several turns and needs its own condition.
 */
export async function observerWaves(): Promise<void> {
  for (let turn = 0; turn < 3; ++turn)
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
