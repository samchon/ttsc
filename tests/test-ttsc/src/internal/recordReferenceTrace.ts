import assert from "node:assert/strict";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";

/** Capture an authored list of files and replay it in a fresh content session. */
export function recordReferenceTrace(root: string, ...listed: string[]) {
  const config = path.join(root, "tsconfig.json");
  const open = () =>
    RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
  const manifests: Record<string, string> = {};
  const contents = open();
  try {
    const proof = CompilerTraceObservations.observe({
      output: [...listed, path.join(root, "main.ts")].join("\n"),
      configPaths: [config],
      configInputs: [],
      compilerArgs: [],
      manifestLine: "7.1",
      manifests,
      contents,
    });
    assert.ok(proof);
    return (): string | undefined => {
      const current = open();
      try {
        return RuntimeInputProof.replay(
          proof,
          path.join(root, "emit"),
          current,
          [],
          manifests,
        );
      } finally {
        current.close();
      }
    };
  } finally {
    contents.close();
  }
}
