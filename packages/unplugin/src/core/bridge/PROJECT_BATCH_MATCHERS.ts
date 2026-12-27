import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";

/** Only the bridge and restoration own immutable change batches (#3519). */
export const PROJECT_BATCH_MATCHERS = new WeakMap<
  NonNullable<TtscProjectRegistration["affected"]>,
  NonNullable<TtscProjectRegistration["affected"]>
>();
