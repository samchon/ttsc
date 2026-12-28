import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

/**
 * What the evaluation of a lint config asked the environment
 * (samchon/ttsc#3906). `linthost/config_evaluation.cjs` records it.
 *
 * It names variables and no values. The process that keeps an evaluation
 * answers the question from its own environment and stores the digest of the
 * answer, so a record holds for each process that answers alike.
 *
 * @evidence contracts/common.md#principled-implementation The question separates the names that a config asked for from a listing of all of them, which is what decides whether another environment gives the same config.
 * @evidence contracts/common.md#clear-and-simple-design One shape travels from the evaluator to both hosts and into their records.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The names that a listing leaves out arrive with the question, so no reader keeps a second list.
 * @evidence contracts/common.md#meaningful-documentation Each member states what the evaluation did, and the comment states who answers.
 */
export interface ConfigEnvironment {
  /** The variables that were asked for by name, set or not. */
  reads: string[];

  /** There when the evaluation asked for the names that are set. */
  listing?: {
    /** Whether it read each listed variable too. */
    values: boolean;

    /**
     * Matches the names that differ between two processes that should share a
     * config, such as the script that a package manager runs.
     */
    unlisted: string;
  };
}

/**
 * Validates a decoded question, and returns nothing for one that is incomplete
 * or that cannot be answered.
 *
 * @evidence contracts/common.md#principled-implementation Each member is checked before use, and the pattern has to compile, so a digest is only made of a question that has an answer.
 * @evidence contracts/common.md#clear-and-simple-design One reader validates the answer of an evaluator and a stored record.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A malformed question is refused and never read as a config that asked nothing.
 * @evidence contracts/common.md#meaningful-documentation The comment states what the caller gets for a question that has no answer.
 */
export function normalizeConfigEnvironment(
  value: unknown,
): ConfigEnvironment | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { listing, reads } = value as { listing?: unknown; reads?: unknown };
  if (
    !Array.isArray(reads) ||
    !reads.every((name) => typeof name === "string" && name !== "")
  )
    return undefined;
  if (listing === undefined) return { reads };
  if (listing === null || typeof listing !== "object") return undefined;
  const { unlisted, values } = listing as {
    unlisted?: unknown;
    values?: unknown;
  };
  if (typeof values !== "boolean" || typeof unlisted !== "string" || !unlisted)
    return undefined;
  try {
    new RegExp(unlisted);
  } catch {
    return undefined;
  }
  return { reads, listing: { values, unlisted } };
}

/**
 * Unites the questions of a config and its bases. The bases are evaluated by
 * the same program, so their listings leave out the same names.
 *
 * @evidence contracts/common.md#principled-implementation The united question asks for every name that one of them asked for, and for the values of a listing when one of them read these.
 * @evidence contracts/common.md#clear-and-simple-design The union is one pass and needs no knowledge of the evaluations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No question is dropped or weakened when they are united.
 * @evidence contracts/common.md#meaningful-documentation The comment states why one pattern stands for all.
 */
export function mergeConfigEnvironments(
  questions: readonly ConfigEnvironment[],
): ConfigEnvironment {
  const listings = questions.flatMap(({ listing }) => listing ?? []);
  return {
    reads: [...new Set(questions.flatMap(({ reads }) => reads))].sort(),
    ...(listings[0] !== undefined && {
      listing: {
        values: listings.some(({ values }) => values),
        unlisted: listings[0].unlisted,
      },
    }),
  };
}

/**
 * Answers a question from an environment, as one digest.
 *
 * The native host reads the records of the plugin factory and compares this
 * digest with its own (`digest` in linthost/config_environment.go), so both
 * write the same bytes. Each name in turn is followed by NUL, which neither a
 * name nor a value can hold. Then a read adds `=` and the value, when there is
 * one, and a listing that reads values adds the value, both closed by another
 * NUL. Names are ordered by their UTF-8 bytes.
 *
 * The parameters have no Node type, because the declarations of the package
 * reach this file and a project that imports it may have no Node types.
 *
 * @evidence contracts/common.md#principled-implementation An absent variable, an empty one and every value give other bytes, and a name that no process shares is left out by the pattern of the question.
 * @evidence contracts/common.md#clear-and-simple-design One function writes the answer for the plugin entries and for the record of the native host.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The environment is hashed as the question asks, and no variable is named here.
 * @evidence contracts/common.md#meaningful-documentation The comment defines the encoding and names the function that shares it.
 */
export function digestConfigEnvironment(
  { listing, reads }: ConfigEnvironment,
  env: Readonly<Record<string, string | undefined>>,
  platform: string = process.platform,
): string {
  // Windows takes `Path` and `PATH` for one name. A character without a single
  // capital keeps its form, as it does in Go.
  const named = (name: string): string =>
    platform !== "win32"
      ? name
      : Array.from(name, (character) => {
          const capital = character.toUpperCase();
          return capital.length === character.length ? capital : character;
        }).join("");
  const values = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) {
    // Windows keeps the folder of each drive under a name that starts with `=`.
    if (value === undefined || name === "" || name.startsWith("=")) continue;
    if (!values.has(named(name))) values.set(named(name), value);
  }
  const ordered = (names: Iterable<string>): string[] =>
    [...new Set(names)].sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    );
  const hash = createHash("sha256");
  for (const name of ordered(reads.map(named))) {
    const value = values.get(name);
    hash.update(`${name}\0${value === undefined ? "" : `=${value}`}\0`);
  }
  if (listing !== undefined) {
    const unlisted = new RegExp(listing.unlisted);
    for (const name of ordered(values.keys()))
      if (!unlisted.test(name))
        hash.update(
          listing.values ? `${name}\0${values.get(name)}\0` : `${name}\0`,
        );
  }
  return hash.digest("hex");
}
