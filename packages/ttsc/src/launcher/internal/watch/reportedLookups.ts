import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckLookups } from "../../../compiler/internal/ResidentCheckLookups";

/**
 * Read from a build's own report what a listing of the compiler leaves out.
 *
 * The listing checks nothing, and the compiler reports a missing path reference
 * only when it checks the source that writes it. The build did check it. Its
 * message can be in any language, so the reference is taken from the source and
 * told by its text in the message. The lines are the English ones a resident
 * host answers with, so one reader yields the same places from both.
 *
 * The report also names the files an import ended at that the Program does not
 * load. A listing that starts after such a file is gone cannot know it.
 *
 * @param report What the build could not resolve (`unresolvedImportsOf`).
 * @returns The errors of missing path references, and the named files whether
 *   they still exist or not.
 * @evidence contracts/common.md#principled-implementation The compiler's own check decided that a reference is missing; the source supplies its text, and the message the extensions tried.
 * @evidence contracts/common.md#clear-and-simple-design One pass over the report answers in the shape of a host's answer, which the trace reader already takes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No lookup rule is repeated and no message is matched by its language.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the listing omits, why the source is read and what the files are for.
 * @evidence contracts/portability.md#os-neutral-implementation Native path functions resolve every file; the compiler writes references with forward slashes.
 * @evidence contracts/performance.md#efficient-algorithms Only sources with a reported reference are read, each once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A report is read once per question to the compiler.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned texts outlive the call.
 */
export function reportedLookups(report: string): ResidentCheckLookups {
  const files = new Set<string>();
  const lines: string[] = [];
  const written = new Map<string, readonly string[]>();
  for (const [, file, code, message] of report.matchAll(
    /^(.*)\0(\d+)\0(.*)$/gm,
  )) {
    if (ENDED.has(Number(code))) {
      for (const [location] of message!.matchAll(ROOTED))
        files.add(path.resolve(location));
      continue;
    }
    if ((code !== "6053" && code !== "6231") || file === "") continue;
    let references = written.get(file!);
    if (references === undefined)
      written.set(file!, (references = referencesOf(file!)));
    // One reference can be the end of another one.
    const [reference] = references
      .filter((text) => message!.includes(text))
      .sort((x, y) => y.length - x.length);
    if (reference === undefined) continue;
    const from = `${file}(1,1): error TS${code}: `;
    if (code === "6053") lines.push(`${from}File '${reference}' not found.`);
    else {
      const extensions = EXTENSIONS.exec(message!);
      if (extensions !== null)
        lines.push(
          `${from}Could not resolve the path '${reference}' with the extensions: ${extensions[0]}.`,
        );
    }
  }
  return { files: [...files], lines };
}

/** What is reported for an import that ended at a file the Program leaves out. */
const ENDED = new Set([2665, 6142, 6263, 7016, 7042]);

/** An absolute path within a message; a module's name is none. */
const ROOTED = /(?<![\w.@/\\-])(?:[A-Za-z]:)?\/[^"'“”„«»]*\.[A-Za-z]+/g;

const EXTENSIONS = /'\.[\w.]+'(?:, '\.[\w.]+')*/;

const REFERENCE =
  /^[^\S\r\n]*\/\/\/\s*<reference\s[^>\r\n]*?\bpath\s*=\s*(["'])([^"'\r\n]+)\1/gm;

/** The path references a source writes, as the compiler's message spells them. */
function referencesOf(file: string): readonly string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // It left meanwhile, which starts a build by itself.
    return [];
  }
  return Array.from(text.matchAll(REFERENCE), ([, , reference]) =>
    reference!.replaceAll("\\", "/"),
  );
}
