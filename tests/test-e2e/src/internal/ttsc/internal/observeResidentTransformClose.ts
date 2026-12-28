import { residentTransformChild } from "./residentTransformChild";

/**
 * Take hold of this fixture client's actual child before requests can retire
 * it.
 *
 * The child is used solely for resource ownership, not reply/queue
 * expectations; no production API or foreign method is replaced. dispose is a
 * termination attempt, so only the actual end of the child with its pipes
 * completes this receipt. A timeout remains a cleanup failure, never successful
 * retirement.
 */
export function observeResidentTransformClose(client: {
  dispose(): void;
}): () => Promise<void> {
  const { ended } = residentTransformChild(client);
  return async () => {
    const failures: unknown[] = [];
    try {
      client.dispose();
    } catch (error) {
      failures.push(error);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ended,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error("Resident transform fixture child did not close"),
              ),
            60_000,
          );
        }),
      ]);
    } catch (error) {
      failures.push(error);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "Resident transform disposal and close failed",
      );
  };
}
