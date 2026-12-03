import path from "node:path";

import { test_packaged_entrypoints_publish_module_faithful_declarations } from "../features/unplugin/native-plugins/adapters/test_packaged_entrypoints_publish_module_faithful_declarations";
import type { InstalledSdk } from "./InstalledSdk";

/** Connects packed adapter declarations to the selected consumer compiler. */
export function verifyInstalledUnpluginDeclarations(
  sdk: InstalledSdk.Workspace,
  project: string,
): Promise<void> {
  const { resolveTsgo } = sdk.fromSdk(
    path.join(sdk.sdk, "lib/compiler/internal/resolveTsgo.js"),
  ) as typeof import("../../../../packages/ttsc/lib/compiler/internal/resolveTsgo");
  return test_packaged_entrypoints_publish_module_faithful_declarations({
    project,
    sdk: sdk.sdk,
    nativeCompiler: resolveTsgo({ cwd: project, env: {} }).binary,
  });
}
