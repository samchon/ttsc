/** The packages told already, each with the file it was searched for. */
const told = new Set<string>();
const MAX_TOLD = 256;

/**
 * Tell in one line that a package lies at a path that is no text, so the search
 * went on without it (samchon/ttsc#3837).
 *
 * One run searches the same package several times and gives the same answer
 * each time, so a package is told once for the file that asks for it.
 *
 * @param specifier The request, whose package is named.
 * @param from The file whose package was searched for.
 * @param location Where the package was found, under a name that is text.
 * @param notice Receives the line.
 * @evidence contracts/common.md#principled-implementation The line names the package, the reason and the place, which the user needs to repair the link.
 * @evidence contracts/common.md#clear-and-simple-design The search decides what is skipped; this function owns the wording and the repetition.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Another package or another asking file is told on its own, so no first case hides a second.
 * @evidence contracts/common.md#meaningful-documentation The prose says why a line comes once, and each parameter is described.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The function receives paths as text and opens none.
 * @evidence contracts/performance.md#efficient-algorithms One pattern and one lookup in a set.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No result is computed that another caller could share.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One key stays per told package and asking file of the process, which are as few as its links to such paths.
 */
export function tellSkippedPackage(
  specifier: string,
  from: string,
  location: string,
  notice: (text: string) => void,
): void {
  const name = /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? specifier;
  const key = `${from}\0${name}`;
  if (told.has(key)) return;
  if (told.size >= MAX_TOLD) {
    const oldest = told.values().next().value;
    if (oldest !== undefined) told.delete(oldest);
  }
  told.add(key);
  notice(
    `ttsc: skipped package ${name}: its path is no UTF-8 text: ${location}\n`,
  );
}
