/**
 * Reads which commands the text of a shell runs.
 *
 * It follows every place where the text itself holds a command: a group, a
 * block, a substitution, the text of an inner shell and the document that a
 * shell reads. It cannot see a command that comes as data, from a script file, a
 * variable or a pipe.
 */
export namespace EvidenceBenchmarkShell {
  /**
   * Returns the words of each command, without what stands before the program: a
   * keyword, an assignment, or a program that runs another one.
   *
   * @param text Command of a `commandExecution` item. Codex joins the arguments
   *   by the rules of a POSIX shell on every system, and the shell that it starts
   *   reads the inner text by its own rules.
   */
  export const commands = (text: string): string[][] => read(text, "posix");

  /** Returns the name of a program without its folder and Windows extension. */
  export const programName = (value: string): string =>
    value
      .split(/[\\/]/u)
      .at(-1)!
      .toLowerCase()
      .replace(/\.(?:cmd|exe|ps1)$/u, "");

  type Dialect = "posix" | "powershell" | "cmd";

  interface IDocument {
    word: string;
    quoted: boolean;
  }

  const ESCAPES: Readonly<Record<Dialect, string>> = {
    posix: "\\",
    powershell: "`",
    cmd: "^",
  };

  /** Each shell with the option after which it takes the text of a command. */
  const SHELLS: ReadonlyMap<string, { dialect: Dialect; option: RegExp }> =
    new Map([
      ["powershell", { dialect: "powershell", option: /^-(?:command|c)$/iu }],
      ["pwsh", { dialect: "powershell", option: /^-(?:command|c)$/iu }],
      ["cmd", { dialect: "cmd", option: /^\/c$/iu }],
      ["bash", { dialect: "posix", option: /^-[a-z]*c[a-z]*$/iu }],
      ["sh", { dialect: "posix", option: /^-[a-z]*c[a-z]*$/iu }],
      ["zsh", { dialect: "posix", option: /^-[a-z]*c[a-z]*$/iu }],
    ]);

  /** Commands that run their arguments as text of the same shell. */
  const EVALUATORS: ReadonlySet<string> = new Set([
    "eval",
    "iex",
    "invoke-expression",
  ]);

  const KEYWORDS: ReadonlySet<string> = new Set([
    "!",
    "call",
    "command",
    "do",
    "elif",
    "else",
    "if",
    "then",
    "time",
    "until",
    "while",
    "{",
  ]);

  /** Programs that run the program named by their arguments. */
  const WRAPPERS: ReadonlySet<string> = new Set([
    "corepack",
    "cross-env",
    "env",
    "exec",
    "nice",
    "nohup",
    "sudo",
    "timeout",
    "xargs",
  ]);

  const ASSIGNMENT = /^\w+\+?=/u;

  /** An option, an assignment or a duration before the wrapped program. */
  const WRAPPER_ARGUMENT = /^(?:-|\w+=|\d+(?:\.\d+)?[smhd]?$)/u;

  const withoutPrefix = (tokens: string[]): string[] => {
    let index = 0;
    while (index < tokens.length) {
      const token: string = tokens[index]!;
      if (KEYWORDS.has(token.toLowerCase()) || ASSIGNMENT.test(token)) index++;
      else if (WRAPPERS.has(programName(token))) {
        index++;
        while (index < tokens.length && WRAPPER_ARGUMENT.test(tokens[index]!))
          index++;
      } else break;
    }
    return tokens.slice(index);
  };

  /**
   * Reads one text by the rules of one shell.
   *
   * @param expandable Whether the text is only input, in which the shell still
   *   runs the substitutions.
   */
  const read = (
    text: string,
    dialect: Dialect,
    expandable: boolean = false,
  ): string[][] => {
    const output: string[][] = [];
    const documents: IDocument[] = [];
    const escape: string = ESCAPES[dialect];
    /** Shell of the current line that reads its commands from the input. */
    let reader: Dialect | undefined;
    let index = 0;

    const take = (pattern: RegExp): RegExpExecArray | null => {
      pattern.lastIndex = index;
      const match: RegExpExecArray | null = pattern.exec(text);
      if (match !== null) index = pattern.lastIndex;
      return match;
    };

    const execute = (words: string[]): void => {
      const tokens: string[] = withoutPrefix(words);
      if (tokens.length === 0) return;
      const name: string = programName(tokens[0]!);
      if (EVALUATORS.has(name)) {
        output.push(...read(tokens.slice(1).join(" "), dialect));
        return;
      }
      const shell = SHELLS.get(name);
      if (shell === undefined) {
        output.push(tokens);
        return;
      }
      const option: number = tokens.findIndex(
        (token, i) => i > 0 && shell.option.test(token),
      );
      if (option === -1) reader = shell.dialect;
      else
        output.push(...read(tokens.slice(option + 1).join(" "), shell.dialect));
    };

    /** Runs the substitution that starts here, if one does. */
    const substitute = (character: string): boolean => {
      if (character === "$" && text[index] === "(" && dialect !== "cmd") {
        index++;
        readCommands(")");
        return true;
      }
      if (character !== "`" || dialect !== "posix") return false;
      readCommands("`");
      return true;
    };

    /** Reads text that a shell expands, to its closing quote or the end. */
    const readExpandable = (closer?: '"'): string => {
      let value = "";
      while (index < text.length) {
        const character: string = text[index++]!;
        if (character === closer) break;
        const next: string | undefined = text[index];
        if (
          character === escape &&
          next !== undefined &&
          (dialect === "powershell" ||
            (dialect === "posix" && /[$`"\\\n]/u.test(next)))
        ) {
          index++;
          if (next !== "\n") value += next;
        } else if (substitute(character)) value += "$";
        else value += character;
      }
      return value;
    };

    /** Reads the documents that the ended line has announced. */
    const readDocuments = (): void => {
      const shell: Dialect | undefined = reader;
      reader = undefined;
      for (const document of documents.splice(0)) {
        const body: RegExpExecArray | null = take(
          new RegExp(`([\\s\\S]*?)^\\t*${document.word}\\r?$`, "muy"),
        );
        // A `<<` whose word stands on no later line was no document.
        if (body === null) continue;
        if (shell !== undefined) output.push(...read(body[1]!, shell));
        else if (!document.quoted)
          output.push(...read(body[1]!, dialect, true));
      }
    };

    /** Reads commands to the closing character of their group or the end. */
    const readCommands = (closer?: ")" | "`"): void => {
      let tokens: string[] = [];
      let word: string | undefined;
      const append = (value: string): void => {
        word = (word ?? "") + value;
      };
      const endWord = (): void => {
        if (word !== undefined) tokens.push(word);
        word = undefined;
      };
      const endCommand = (): void => {
        endWord();
        const ended: string[] = tokens;
        tokens = [];
        execute(ended);
      };
      while (index < text.length) {
        if (
          word === undefined &&
          dialect !== "cmd" &&
          take(/#[^\n]*/uy) !== null
        )
          continue;
        if (dialect === "posix") {
          const document: RegExpExecArray | null = take(
            /(?<!<)<<-?[^\S\n]*(?:\\(\w+)|(['"]?)(\w+)\2)/uy,
          );
          if (document !== null) {
            endWord();
            documents.push({
              word: document[1] ?? document[3]!,
              quoted: document[1] !== undefined || document[2] !== "",
            });
            continue;
          }
          const literal: RegExpExecArray | null = take(
            /\$'((?:[^'\\]|\\[\s\S])*)'/uy,
          );
          if (literal !== null) {
            append(literal[1]!);
            continue;
          }
        } else if (dialect === "powershell") {
          if (take(/<#[\s\S]*?#>/uy) !== null) continue;
          const literal: RegExpExecArray | null = take(
            /@(['"])[^\S\n]*\n([\s\S]*?)\n\1@/uy,
          );
          if (literal !== null) {
            append("");
            if (literal[1] === '"')
              output.push(...read(literal[2]!, dialect, true));
            continue;
          }
          const variable: RegExpExecArray | null = take(/\$\{[^}]*\}/uy);
          if (variable !== null) {
            append(variable[0]);
            continue;
          }
        }
        const character: string = text[index++]!;
        if (character === closer) break;
        if (character === escape) {
          if (take(/\r?\n/uy) !== null) {
            if (dialect === "powershell") endWord();
          } else append(text[index++] ?? "");
        } else if (character === '"') append(readExpandable('"'));
        else if (character === "'" && dialect !== "cmd")
          append(take(/([^']*)'?/uy)![1]!);
        else if (substitute(character)) append("$");
        else if (character === "(") {
          readCommands(")");
          // A group ends as a command does. Only PowerShell gives its value to
          // the command around it, and `<(` and `>(` give a file.
          if (dialect !== "powershell" && !/[<>]$/u.test(word ?? ""))
            endCommand();
        } else if (character === "\n") {
          endCommand();
          readDocuments();
        } else if (
          /[;|&)]/u.test(character) ||
          (dialect === "powershell" && /[{}]/u.test(character))
        )
          endCommand();
        else if (/\s/u.test(character)) endWord();
        else if (
          character === "=" &&
          dialect === "powershell" &&
          [...tokens, ...(word === undefined ? [] : [word])]
            .join(" ")
            .startsWith("$")
        )
          // The right side of an assignment is a command of its own.
          endCommand();
        else append(character);
      }
      endCommand();
    };

    if (expandable) readExpandable();
    else readCommands();
    return output;
  };
}
