"use client";

import { WorkerConnector } from "tgrid";

import type { ICompilerService } from "../structures/ICompilerService";
import type { ICreateCompilerClientOptions } from "../structures/ICreateCompilerClientOptions";
import {
  type ICompilerConnector,
  createCompilerClientSession,
} from "./internal/createCompilerClientSession";

/**
 * UI-side singleton: connect to the playground worker over tgrid and return the
 * typed `ICompilerService` driver.
 *
 * One connection generation owns the cached promise and connector. A reset
 * invalidates that generation before awaiting it, so a late settlement cannot
 * replace a newer connection or clear its retry state.
 *
 * A Worker whose script is missing or fails while it loads never answers, and
 * tgrid reports none of its errors. The connection therefore fails after a
 * minute. The Worker answers before it loads the compiler, so the minute covers
 * its script alone.
 *
 * @evidence contracts/common.md#principled-implementation Delegates connection-generation ownership to createCompilerClientSession while supplying real tgrid WorkerConnector instances.
 * @evidence contracts/common.md#clear-and-simple-design Keeps tgrid construction at the public boundary while generation fencing lives in the transport-agnostic internal session.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Worker replacement uses tgrid's connector API; ordinary connection rejection remains failure rather than a synthetic driver.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs define promise ownership, timeout rationale and stale-settlement behavior under the documentation skill.
 */
export function createCompilerClient(options: ICreateCompilerClientOptions): {
  connect(): Promise<ICompilerService>;
  reset(): Promise<void>;
} {
  return createCompilerClientSession(
    () => new WorkerConnector(null, null) as unknown as ICompilerConnector,
    options.workerUrl,
  );
}
