import fs from "node:fs";

import { RuntimeEmitBundle } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";

/**
 * Give the existing run directory `directory` an artifact holding `outputs`, as
 * a run gets one from a stored build, and return what the restore answered. The
 * document it came from is removed, so the run owns the only name of the
 * bytes.
 */
export function placeRunBundle(
  directory: string,
  outputs: readonly [name: string, text: string][],
): boolean {
  const document = directory + ".emit";
  RuntimeEmitBundle.archive(
    document,
    outputs.map(([name, text]) => [name, Buffer.from(text)]),
    "record",
  );
  try {
    return RuntimeEmitBundle.restore(
      document,
      directory,
      RuntimeEmitBundle.inspect(document),
    );
  } finally {
    fs.unlinkSync(document);
  }
}
