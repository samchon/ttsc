/**
 * The command line of a Windows program, for starts that Node cannot quote.
 *
 * Windows gives a program one text, and the program splits it by itself. Node
 * writes that text for an ordinary program. A `.cmd` file needs the command
 * processor, which reads the text once before by rules of its own. A caller
 * hides each quoted argument from that reading behind a variable.
 *
 * @evidence contracts/common.md#principled-implementation Each member follows one documented reader: quote the argument rules of the Microsoft C runtime, and SWITCHES the start of cmd.exe.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns what the starts of a `.cmd` file share; the caller owns the choice of the program and its start.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path or argument is refused or rewritten to fit.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs say who reads the text, and in which order.
 * @evidence contracts/portability.md#os-neutral-implementation Only Windows gives a program one text; the caller asks for it there and passes separate arguments elsewhere. Nothing here reads the platform, so each system tests it.
 * @evidence contracts/performance.md#efficient-algorithms An argument is passed over twice. A long run of backslashes without a quote behind it is read again from each of its characters.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A line is made once for one start.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function returns a text and holds nothing.
 */
export namespace WindowsCommandLine {
  /**
   * Switches of `cmd.exe` in front of the command that it runs.
   *
   * `/d` skips the commands that the registry adds to each start. `/v:off`
   * keeps a name between two exclamation marks from being replaced. `/s`
   * removes the outer quotes of the command and nothing else, and `/c` ends
   * `cmd.exe` with it.
   */
  export const SWITCHES: readonly string[] = ["/d", "/v:off", "/s", "/c"];

  /**
   * Quote one argument so that the started program reads it back unchanged.
   *
   * A backslash is an ordinary character except in front of a quote, so only a
   * run of them before a quote, or at the end, is written twice.
   *
   * @evidence contracts/common.md#principled-implementation The Microsoft C runtime halves backslashes only before a quote and reads an escaped quote as text, so exactly those runs are doubled.
   * @evidence contracts/common.md#clear-and-simple-design Two replacements cover the two places where a backslash is special, and the quotes always stand, also around an empty argument.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every argument is quoted by the same rule instead of by a guess whether it needs it.
   * @evidence contracts/common.md#meaningful-documentation The native prose states the one place in which a backslash is special.
   * @evidence contracts/portability.md#os-neutral-implementation The rule belongs to the Microsoft C runtime; other systems need no quotes, and their callers do not ask.
   * @evidence contracts/performance.md#efficient-algorithms Two passes over one argument; a run of backslashes that ends without a quote is read again from each of its characters.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work An argument is quoted once for one start.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function returns a text and holds nothing.
   */
  export function quote(argument: string): string {
    return `"${argument
      .replace(/(\\*)"/g, '$1$1\\"')
      .replace(/(\\*)$/, "$1$1")}"`;
  }
}
