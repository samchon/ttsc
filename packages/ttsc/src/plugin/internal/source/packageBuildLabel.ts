import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { ConfigJsonText } from "../../../internal/ConfigJsonText";

/**
 * What names the code of an installed ttsc package in every stored record: its
 * manifest version, and after an edit of its JavaScript also a digest of every
 * edited file and of every file that was added for one to load.
 *
 * A patch keeps the version, so the version alone let a patched ttsc serve what
 * the unpatched one had stored (samchon/ttsc#2625). An edit by hand leaves no
 * mark either, so the content decides (samchon/ttsc#2483).
 *
 * The package's own `lib/contents.js`, written by `build/pack.cjs`, tells the
 * edits. It also decides which copy of a module the executables run, so the
 * label moves exactly where the running code does. A package that was built
 * without it has only its version.
 *
 * WARNING (samchon/ttsc#1726): the executables have loaded that file already,
 * so it is taken from the module cache. A lookup would be an input to a module
 * resolution recorder that runs at the time.
 *
 * @param root The package directory.
 * @returns The label; `"0.0.0"` stands for a manifest without a version.
 * @throws When the manifest or an existing module cannot be read.
 * @evidence contracts/common.md#principled-implementation A published version names one content, and the packed digests tell each file that departs from it.
 * @evidence contracts/common.md#clear-and-simple-design The loader of the package and its label ask one owner, so they cannot disagree about an edit.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contents decide, not the marks of known patch tools, and an unreadable file is an error rather than a plain label.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the label, the defects it prevents, its source and the lookup it avoids.
 * @evidence contracts/portability.md#os-neutral-implementation Node path APIs name the file, and the digests use the package's own forward-slash names.
 * @evidence contracts/performance.md#efficient-algorithms One manifest read, one existence check and one stat for each module that the process has not asked about; a file is read only when no kept content covers its stamp. Only an edited package lists its code folders.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The process-wide owner of the label (`ttscBuildLabel`) keeps it, and `lib/contents.js` keeps the contents.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained here.
 */
export function packageBuildLabel(root: string): string {
  const { version = "0.0.0" } = ConfigJsonText.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  ) as { version?: string };
  const file = path.join(root, "lib", "contents.js");
  if (!fs.existsSync(file)) return version;
  const native = createRequire(file);
  const { label } = (native.cache[file]?.exports ?? native(file)) as {
    label(): string | undefined;
  };
  const edits = label();
  return edits === undefined ? version : `${version}+patched.${edits}`;
}
