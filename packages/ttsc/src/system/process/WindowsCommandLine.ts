/**
 * The command line of a Windows program, for starts that Node cannot quote.
 *
 * Windows gives a program one text, and the program splits it by itself. Node
 * writes that text for an ordinary program. A `.cmd` file needs the command
 * processor, which reads the text once before by rules of its own.
 *
 * @evidence contracts/common.md#principled-implementation Each function follows one documented reader: quote the argument rules of the Microsoft C runtime, and shell the caret of cmd.exe and the quotes that its /s switch removes.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns both readers; the caller owns the choice of the program and its start.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every special character is escaped by its rule, and no path or argument is refused or rewritten to fit.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs say who reads the text, and in which order.
 * @evidence contracts/portability.md#os-neutral-implementation Only Windows gives a program one text; the caller asks for it there and passes separate arguments elsewhere. The functions read no platform, so each system tests them.
 * @evidence contracts/performance.md#efficient-algorithms Each function passes a fixed number of times over the text of its arguments. A long run of backslashes without a quote behind it is read again from each of its characters.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A line is made once for one start.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The functions return texts and hold nothing.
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

  /**
   * Make the arguments with which `cmd.exe` starts a program.
   *
   * The start must set `windowsVerbatimArguments`, because the last argument is
   * already one quoted text.
   *
   * @param program Name or path of the program, which may hold a space.
   * @param args Arguments of the program.
   * @evidence contracts/common.md#principled-implementation A caret takes the meaning of each special character from cmd.exe, so the program receives the text that quote made; the outer quotes are the pair that /s removes.
   * @evidence contracts/common.md#clear-and-simple-design The function returns arguments and starts nothing, so every caller keeps its own way to start.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The program is escaped like its arguments, so a path with a space is no special case.
   * @evidence contracts/common.md#meaningful-documentation The native prose names the option that the caller must set and why.
   * @evidence contracts/portability.md#os-neutral-implementation `cmd.exe` exists on Windows alone; a caller on another system starts the program itself.
   * @evidence contracts/performance.md#efficient-algorithms Each argument is quoted, escaped and joined once.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A line is made once for one start.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function starts nothing and holds nothing.
   */
  export function shell(program: string, args: readonly string[]): string[] {
    const line = [
      escape(program),
      ...args.map((argument) => escape(quote(argument))),
    ].join(" ");
    return [...SWITCHES, `"${line}"`];
  }

  /** Take the meaning of every special character from `cmd.exe`. */
  function escape(text: string): string {
    return text.replace(/([()\][%!^"`<>&|;,= *?])/g, "^$1");
  }
}
