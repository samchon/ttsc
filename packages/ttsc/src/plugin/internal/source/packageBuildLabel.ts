import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ConfigJsonText } from "../../../internal/ConfigJsonText";

/**
 * What names the code of an installed ttsc package in every stored record: its
 * manifest version, and for a package that a patch tool marked also a digest of
 * its JavaScript.
 *
 * A patch keeps the version, so the version alone let a patched ttsc serve what
 * the unpatched one had stored (samchon/ttsc#2625).
 *
 * WARNING: `build/pack.cjs` makes an executable run the separate files by the
 * same marks. Change both together; the unit case of the pack asks both about
 * every install layout.
 *
 * @param root The package directory.
 * @returns The label; `"0.0.0"` stands for a manifest without a version.
 * @throws When the manifest, the listing or a module cannot be read.
 * @evidence contracts/common.md#principled-implementation A published version names one content, and only a mark says that an installation departs from it; the digest then covers every JavaScript file by name and bytes.
 * @evidence contracts/common.md#clear-and-simple-design One label answers for every store; the marks and the digest are its two steps.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contents are hashed, not times or sizes, and an unreadable file is an error rather than a plain label.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the label, the defect it prevents and the rule it shares with the pack.
 * @evidence contracts/portability.md#os-neutral-implementation Names in the digest use forward slashes and are sorted, so the label does not depend on the platform's listing order.
 * @evidence contracts/performance.md#efficient-algorithms An ordinary installation costs one manifest read, one listing and one existence check per parent directory, with one more for the patches beside each node_modules; one below a Yarn state file also reads that file, and a marked one its JavaScript files, once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The process-wide owner of the label (`ttscBuildLabel`) keeps it.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function packageBuildLabel(root: string): string {
  const { version = "0.0.0" } = ConfigJsonText.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ) as { version?: string };
  if (!isPatched(root)) return version;
  const hash = crypto.createHash("sha256");
  for (const folder of ["driver", "internal", "lib"]) {
    const directory = path.join(root, folder);
    if (!fs.existsSync(directory)) continue;
    for (const name of (
      fs.readdirSync(directory, { recursive: true }) as string[]
    )
      .filter((name) => /\.c?js$/.test(name))
      .map((name) => name.split(path.sep).join("/"))
      .sort()) {
      const text = fs.readFileSync(path.join(directory, name));
      hash.update(`${folder}/${name}\0${text.length}\0`).update(text);
    }
  }
  return `${version}+patched.${hash.digest("hex")}`;
}

/** Whether a patch tool marked the package at `root`. */
function isPatched(root: string): boolean {
  if (
    /[\\/](?:[^\\/]*_patch_hash=|ttsc-patch-)[^\\/]*[\\/]/.test(root) ||
    fs
      .readdirSync(root)
      .some((name) => /^\.(?:patched$|patch-package\.json$|bun-tag-)/.test(name))
  )
    return true;
  // `patch-package`, and pnpm with hoisted packages, leave only the patch file
  // of the project. Yarn's `node-modules` linker names a patch only in the
  // project's state file.
  let folder = path.dirname(root);
  while (folder !== path.dirname(folder)) {
    const installed = path.basename(folder) === "node_modules";
    folder = path.dirname(folder);
    const patches = path.join(folder, "patches");
    if (
      installed &&
      fs.statSync(patches, { throwIfNoEntry: false })?.isDirectory() === true &&
      fs
        .readdirSync(patches)
        .some((name) => /(?:^|\+\+)ttsc[+@.].*patch$/.test(name))
    )
      return true;
    const state = path.join(folder, "node_modules", ".yarn-state.yml");
    if (fs.existsSync(state))
      return fs.readFileSync(state, "utf8").includes('\n"ttsc@patch:');
  }
  return false;
}
