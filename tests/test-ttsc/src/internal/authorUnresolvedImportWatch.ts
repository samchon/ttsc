import assert from "node:assert/strict";

import type { UnresolvedImportPlace } from "../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { UnresolvedImportWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { inspectCreatedDirectory } from "../../../../packages/ttsc/src/launcher/internal/watch/inspectCreatedDirectory";
import { authorDirectoryWatches } from "./authorDirectoryWatches";

type Answer = { files: string[]; places: UnresolvedImportPlace[] };

/**
 * The real watch of unresolved imports over real files, whose compiler and
 * directory events are authored.
 */
export function authorUnresolvedImportWatch() {
  const backend = authorDirectoryWatches();
  const builds: (string | undefined)[] = [];
  const errors: unknown[] = [];
  const questions: {
    reject: (error: Error) => void;
    resolve: (answer: Answer) => void;
  }[] = [];
  const watch = new UnresolvedImportWatch({
    hears: () => () => false,
    holds: () => false,
    inspect: (directory) => inspectCreatedDirectory(directory, new Set()),
    locate: () =>
      new Promise<Answer>((resolve, reject) =>
        questions.push({ reject, resolve }),
      ),
    onAppear: (location) => builds.push(location),
    onError: (error) => errors.push(error),
    openDirectoryWatch: backend.open,
  });
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  return {
    /** Answer one question of the compiler with places. */
    answer: (
      question: number,
      ...places: UnresolvedImportPlace[]
    ): Promise<void> => {
      questions[question]!.resolve({ files: [], places });
      return turn();
    },

    /** The builds asked for, each with the file that appeared. */
    builds,

    errors,

    /** Fail one question of the compiler. */
    fail: (question: number, error: Error): Promise<void> => {
      questions[question]!.reject(error);
      return turn();
    },

    /** Report the unresolved imports of a build. */
    follow: (imports: string): Promise<void> => {
      watch.follow(imports);
      return turn();
    },

    questions,

    /** Tell every open watch of a directory one name in it. */
    tell: (location: string, name: string): Promise<void> => {
      const heard = backend.watches.filter(
        (one) => one.active && one.location === location,
      );
      assert.notEqual(heard.length, 0, `${location} is watched`);
      for (const { listener } of heard) listener("rename", name);
      return turn();
    },

    watch,

    /** How many directories are watched now. */
    watched: () => backend.watches.filter(({ active }) => active).length,
  };
}
