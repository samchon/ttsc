import crypto from "node:crypto";

import { environmentInputReader } from "./environmentInputReader";

/**
 * The form in which a store on disk keeps the environment variables that
 * plugins read: each name with a digest of its value.
 *
 * A config can read a token, and CI uploads cache folders, so a stored value
 * would leave the machine (samchon/ttsc#3916). A digest hides a random token. A
 * value from a small set, such as `production`, can still be guessed from it.
 *
 * A result in memory keeps the values. A store writes {@link of} it and reads
 * the values back from the present environment through {@link restore}, which is
 * also the proof that the result may be used there. Every store keeps the
 * digests in the field that once held the values, so a released reader compares
 * a digest with a value and refuses, and {@link is} refuses a stored value.
 *
 * @evidence contracts/common.md#principled-implementation SHA-256 over the JSON text keeps an unset variable apart from an empty one, so a digest decides reuse exactly as its value would.
 * @evidence contracts/common.md#clear-and-simple-design One owner writes, checks and restores the stored form for the runtime builds, the shared compiles, the project records and Metro.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every variable is treated alike, without a list of secret names, and a stored plain value is refused instead of digested late.
 * @evidence contracts/common.md#meaningful-documentation The prose states why values stay off the disk, what a digest cannot hide and how old and new readers meet.
 * @evidence contracts/portability.md#os-neutral-implementation `environmentInputReader` owns the name rule of each system. The digest depends on the value alone.
 * @evidence contracts/performance.md#efficient-algorithms Each recorded variable costs one hash of its value.
 * @evidence contracts/performance.md#reuse-equivalent-work A matching digest stands for an equal value. The digests themselves are not kept.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each call returns its own map and retains nothing.
 */
export namespace EnvironmentInputDigests {
  /**
   * The stored form of one value, null for an unset variable.
   *
   * @evidence contracts/common.md#principled-implementation JSON writes null and every string differently, so no string shares the digest of an unset variable.
   * @evidence contracts/common.md#clear-and-simple-design One value gives one text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The whole value is hashed.
   * @evidence contracts/common.md#meaningful-documentation The summary states what null stands for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Hashing text has no platform rule.
   * @evidence contracts/performance.md#efficient-algorithms One hash over the value.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller decides what an equal digest allows.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function digest(value: string | null): string {
    return crypto
      .createHash("sha256")
      .update(JSON.stringify(value))
      .digest("hex");
  }

  /**
   * The stored form of the variables a result was produced under.
   *
   * @evidence contracts/common.md#principled-implementation Every name stays, with the digest of its own value.
   * @evidence contracts/common.md#clear-and-simple-design The map keeps its names and their order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No entry is left out for a store.
   * @evidence contracts/common.md#meaningful-documentation The summary names the input and the namespace explains the form.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Names pass unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One pass and one hash per entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A stored form is made for each write.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the returned map.
   */
  export function of(
    inputs: Readonly<Record<string, string | null>>,
  ): Record<string, string> {
    // `Object.fromEntries` defines a name such as `__proto__` as an entry.
    return Object.fromEntries(
      Object.entries(inputs).map(([name, value]) => [name, digest(value)]),
    );
  }

  /**
   * Whether a decoded document holds this form. A document of an older format
   * holds plain values, or null, and is refused with every damaged one.
   *
   * @evidence contracts/common.md#principled-implementation Every value has to be a complete digest, so one that cannot match any environment never reaches the comparison.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves each reader of a store. An absent map is the reader's own case.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts One bad entry refuses the map. None is dropped or converted.
   * @evidence contracts/common.md#meaningful-documentation The prose states what an older document looks like.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It checks decoded JSON.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the entries.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each decoded document is checked itself.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function is(
    value: unknown,
  ): value is Readonly<Record<string, string>> {
    return (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.entries(value).every(
        ([name, recorded]) =>
          name.length !== 0 &&
          typeof recorded === "string" &&
          /^[0-9a-f]{64}$/.test(recorded),
      )
    );
  }

  /**
   * The stored variables with the values that they have in `environment`, or
   * undefined when one has another value than the stored one.
   *
   * @evidence contracts/common.md#principled-implementation A present value whose digest is the stored one is the recorded value, so the returned map is the one that was stored.
   * @evidence contracts/common.md#clear-and-simple-design Proof and values come from one reading of the environment.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A difference in one variable refuses the whole map.
   * @evidence contracts/common.md#meaningful-documentation The summary states both answers.
   * @evidence contracts/portability.md#os-neutral-implementation `environmentInputReader` answers each name by the rule of its system.
   * @evidence contracts/performance.md#efficient-algorithms One question and one hash per variable until the first difference.
   * @evidence contracts/performance.md#reuse-equivalent-work A returned map says that a result compiled under the stored values may be used.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the returned map.
   */
  export function restore(
    digests: Readonly<Record<string, string>>,
    environment: NodeJS.ProcessEnv | ((name: string) => string | undefined),
  ): Record<string, string | null> | undefined {
    const current = environmentInputReader(environment);
    const values: [name: string, value: string | null][] = [];
    for (const [name, recorded] of Object.entries(digests)) {
      const value = current(name);
      if (digest(value) !== recorded) return undefined;
      values.push([name, value]);
    }
    return Object.fromEntries(values);
  }
}
