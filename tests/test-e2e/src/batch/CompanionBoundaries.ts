import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { CompilerArchives } from "../../../utils/src/CompilerArchives";
import { OwnedE2eEntry } from "./OwnedE2eEntry";

/**
 * Connect a boundary cell to the second process that runs part of its cases.
 *
 * The coverage ledger marks those cases with the `companion` lane. They never
 * see the installed SDK. The cell lends them only its immutable compiler
 * archives, and takes them back after the native owner has confirmed that the
 * whole process tree of the companion is gone.
 */
export namespace CompanionBoundaries {
  /** Selects the companion's part of a cell; its value is the request file. */
  export const OPTION = "--boundary-companion=";

  /** The part of the archive owner that a borrowing case needs. */
  export type Lender = Pick<CompilerArchives.Owner, "borrow">;

  /**
   * Start the companion of a cell and return the function that joins it.
   *
   * Joining rejects when a companion case failed. The companion has then
   * printed its own report. With an unknown retirement the archives stay
   * retained, because a reader may still be alive.
   */
  export function start(
    cell: string,
    archives: Lender | undefined,
  ): () => Promise<void> {
    const folder = TestProject.tmpdir("ttsc-boundary-companion-");
    const request = path.join(folder, "request.json");
    const loan = archives?.borrow();
    fs.writeFileSync(request, JSON.stringify(loan?.artifacts ?? null));
    let retirement: "joined" | "not-started" | "unknown" = "unknown";
    const settled = OwnedE2eEntry.run({
      entry: path.resolve(import.meta.dirname, "../main.ts"),
      args: [`--boundary-cell=${cell}`, OPTION + request],
      observeRetirement: (state) => {
        retirement = state;
      },
    }).then(
      (result): unknown =>
        result.error ??
        (result.status === 0
          ? undefined
          : new Error(
              `Companion of boundary cell ${cell} ended with ${result.signal ?? `code ${result.status}`}; its own report is above`,
            )),
      (error: unknown) => error,
    );
    return async () => {
      const failures: unknown[] = [];
      const failure = await settled;
      if (failure !== undefined) failures.push(failure);
      try {
        if (retirement === "unknown") {
          const reason = `Companion of boundary cell ${cell} has an unknown retirement`;
          TestProject.retainTemporaryDirectory(folder, reason);
          loan?.retain(reason);
        } else {
          loan?.assertAvailable();
          loan?.release();
        }
      } catch (error) {
        failures.push(error);
      }
      if (failures.length)
        throw new AggregateError(failures, `Companion of ${cell} failed`);
    };
  }

  /**
   * Read the archives that the cell lent to this companion process.
   *
   * The cell stays the owner. It qualifies the archives before the loan and
   * after the join; the reader here compares their bytes on its own.
   */
  export function receive(request: string): Lender | undefined {
    const artifacts = JSON.parse(fs.readFileSync(request, "utf8")) as
      | readonly CompilerArchives.Artifact[]
      | null;
    if (artifacts === null) return undefined;
    const assertAvailable = (): void => {
      for (const artifact of artifacts)
        assert.equal(
          crypto
            .createHash("sha256")
            .update(fs.readFileSync(artifact.archive))
            .digest("hex"),
          artifact.sha256,
          `Lent compiler archive changed: ${artifact.name}`,
        );
    };
    return {
      borrow: () => {
        assertAvailable();
        let retained: string | undefined;
        return {
          artifacts,
          assertAvailable,
          retain: (reason) => {
            retained ??= reason;
          },
          release: () =>
            assert.equal(retained, undefined, "Lent archives are retained"),
        };
      },
    };
  }
}
