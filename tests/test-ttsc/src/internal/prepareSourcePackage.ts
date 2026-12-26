import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { SourceBuildFixture } from "./SourceBuildFixture";

/** Answer preparation of one installed standard package in a source build. */
export function prepareSourcePackage(fixture: SourceBuildFixture) {
  const tuple = { goVersion: "go1.27.0" };
  const manifest = JSON.stringify({
    release: "unit",
    tuple,
    packs: [{ name: "std", length: 1, decodedBytes: 1 }],
    actions: [
      {
        pack: "std",
        packagePath: "fmt",
        modulePath: "std",
        moduleVersion: tuple.goVersion,
        moduleRole: "standard",
      },
    ],
  });
  const prepared = JSON.stringify({
    selectedPacks: ["std"],
    downloadedPacks: 0,
    requests: 0,
    compressedBytes: 0,
    decodedBytes: 0,
    downloadMillis: 0,
    extractMillis: 0,
    admissionMillis: 0,
    totalMillis: 0,
    storage: {
      baseBytes: 1,
      baseFiles: 1,
      overlayBytes: 0,
      overlayFiles: 0,
      stagingBytes: 0,
      stagingFiles: 0,
      pinnedBytes: 0,
    },
  });
  const file = path.join(fixture.root, "manifest.json");
  fs.writeFileSync(file, manifest);
  const answer = fixture.go.reply;
  fixture.go.reply = (query) => {
    const command = query.args[0];
    if (command === "-tuple") return { stdout: JSON.stringify(tuple) };
    if (command === "list") return { stdout: "fmt|std||false\n" };
    if (command === "-root") return { stdout: prepared };
    return answer(query);
  };
  return {
    ...fixture.env,
    TTSC_PACKAGE_ARTIFACTS: "1",
    TTSC_PACKAGE_ARTIFACT_HELPER: fixture.go.binary,
    TTSC_PACKAGE_ARTIFACT_MANIFEST: file,
    TTSC_PACKAGE_ARTIFACT_SHA256: crypto
      .createHash("sha256")
      .update(manifest)
      .digest("hex"),
  };
}
