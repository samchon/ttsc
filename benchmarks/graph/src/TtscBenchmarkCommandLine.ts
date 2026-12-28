/** Command-line parsing contracts shared by benchmark entrypoints. */
export namespace TtscBenchmarkCommandLine {
  /** Parsed named values, boolean flags, and positional arguments. */
  export interface IArguments {
    /** Every value of each named option, in the given order. */
    lists: Record<string, string[]>;

    /** Named options that carry string values. */
    values: Record<string, string>;

    /** Boolean option tokens, including their leading `--`. */
    flags: Set<string>;

    /** Arguments that were not introduced by an option token. */
    positional: string[];
  }

  /** Declares every argument that a command accepts. */
  export interface IOptions {
    /** Option names that take no value. */
    flags?: readonly string[];

    /** Whether the command takes positional arguments. False by default. */
    positional?: boolean;

    /** Option names whose repeated values are joined with commas. */
    repeatable?: readonly string[];

    /** Option names that take a value, as `--name=value` or `--name value`. */
    values?: readonly string[];
  }

  /**
   * Parses the arguments of a command.
   *
   * An argument that the command does not declare is an error. A mistyped
   * `--no-website` would otherwise publish (#3670).
   */
  export function parse(
    arguments_: readonly string[],
    options: IOptions = {},
  ): IArguments {
    const flags: Set<string> = new Set(options.flags ?? []);
    const repeatable: Set<string> = new Set(options.repeatable ?? []);
    const valueOptions: Set<string> = new Set(options.values ?? []);
    const output: IArguments = {
      lists: {},
      values: {},
      flags: new Set<string>(),
      positional: [],
    };
    for (let index: number = 0; index < arguments_.length; ++index) {
      const argument: string = arguments_[index]!;
      // pnpm forwards the separator of `pnpm run start -- --all`.
      if (argument === "--") continue;
      if (argument.startsWith("--") === false) {
        if (options.positional !== true)
          throw new Error(`unexpected argument ${argument}`);
        output.positional.push(argument);
        continue;
      }
      const equals: number = argument.indexOf("=");
      const name: string = argument.slice(
        2,
        equals === -1 ? undefined : equals,
      );
      if (flags.has(name)) {
        if (equals !== -1) throw new Error(`--${name} takes no value`);
        output.flags.add(argument);
        continue;
      }
      if (valueOptions.has(name) === false)
        throw new Error(
          `unknown option --${name}; choose ${[...flags, ...valueOptions]
            .map((known: string): string => `--${known}`)
            .join(", ")}`,
        );
      const value: string | undefined =
        equals === -1 ? arguments_[++index] : argument.slice(equals + 1);
      if (!value || (equals === -1 && value.startsWith("--")))
        throw new Error(`--${name} requires a value`);
      (output.lists[name] ??= []).push(value);
      assignValue(output.values, name, value, repeatable);
    }
    return output;
  }

  /** Splits a comma-delimited option into its non-empty trimmed entries. */
  export function splitCommaSeparated(value: string): string[] {
    return value
      .split(",")
      .map((entry: string): string => entry.trim())
      .filter((entry: string): boolean => entry.length !== 0);
  }

  function assignValue(
    values: Record<string, string>,
    name: string,
    value: string,
    repeatable: ReadonlySet<string>,
  ): void {
    values[name] =
      repeatable.has(name) === true && values[name] !== undefined
        ? `${values[name]},${value}`
        : value;
  }
}
