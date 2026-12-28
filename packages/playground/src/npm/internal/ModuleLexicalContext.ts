import type { ModuleToken } from "./ModuleToken";

/**
 * What the source can go on with behind the tokens read so far.
 *
 * JavaScript gives two characters two meanings. A slash divides behind a value
 * and opens a regular expression elsewhere. A brace opens an object where a
 * value is expected and a block elsewhere, and the slash behind its end depends
 * on that again. Both questions have one answer here, the position:
 *
 * - `statement`: a statement can begin.
 * - `default`: the same behind `export default`, except that a brace opens an
 *   object.
 * - `operand`: an expression needs a value.
 * - `operator`: a value or a name ended.
 *
 * No operator joins a value and a brace, so a brace at `operator` opens a block
 * whatever the value was (samchon/ttsc#3816).
 *
 * This is no parser. It takes the end of an object type for the end of a value,
 * so a regular expression that follows `type A = {}` without a semicolon counts
 * as a division. A label counts only behind a semicolon or a block.
 *
 * @evidence contracts/common.md#principled-implementation Every token moves one position by the grammar of ECMAScript and TypeScript, and each open delimiter remembers what follows its end.
 * @evidence contracts/common.md#clear-and-simple-design One position and one stack of frames answer for the slash and for the brace, so the two cannot disagree.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No list of previous tokens stands for a rule; what the class cannot tell is stated as a limit.
 * @evidence contracts/common.md#meaningful-documentation Native prose defines the four positions, the reason of the block rule and the known limits.
 */
export class ModuleLexicalContext {
  /** What was read so far, in the order of the source. */
  public readonly tokens: ModuleToken[] = [];

  private readonly frames: IFrame[] = [
    openFrame("root", { block: true, after: "statement" }),
  ];

  /** The braces and substitutions among the frames, which `}` can close. */
  private closable = 0;
  private position: Position = "statement";

  /** The position before the last token. */
  private before: Position = "statement";

  /**
   * Whether a slash opens a regular expression here.
   *
   * @evidence contracts/common.md#principled-implementation Only a finished value or name can be divided.
   * @evidence contracts/common.md#clear-and-simple-design The answer is one comparison of the position.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The previous character is never asked, since it does not decide.
   * @evidence contracts/common.md#meaningful-documentation The summary states the question.
   */
  public get regexAllowed(): boolean {
    return this.position !== "operator";
  }

  /**
   * Take an identifier or keyword.
   *
   * @evidence contracts/common.md#principled-implementation A member name is a value whatever it spells. A keyword sets the position that its grammar gives.
   * @evidence contracts/common.md#clear-and-simple-design The heads whose body comes later are noted here, and the brace that opens the body takes them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts `as`, `satisfies` and `is` count as operators only where one can stand, since each is an ordinary name elsewhere.
   * @evidence contracts/common.md#meaningful-documentation The inline comment explains the position of an async function.
   */
  public pushWord(value: string): void {
    const previous = this.tokens[this.tokens.length - 1];
    const member =
      previous?.kind === "punct" && MEMBER_PUNCTUATION.has(previous.value);
    const { position } = this;
    if (!member) {
      if (isHeadKind(value)) {
        // An async function stands where its `async` stands.
        const start =
          value === "function" && wordOf(previous) === "async"
            ? this.before
            : position;
        this.frame.heads.push({ kind: value, expression: start === "operand" });
      } else if (value === "case" && this.frame.block) this.frame.inCase = true;
    }
    this.push(
      { kind: "word", value, member },
      member ? "operator" : positionAfterWord(value, position),
    );
  }

  /**
   * Take a string, number, template or regular expression.
   *
   * @evidence contracts/common.md#principled-implementation Each of them is a finished value.
   * @evidence contracts/common.md#clear-and-simple-design The lexer decides the token, and the position is the same for all.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The token is kept as given.
   * @evidence contracts/common.md#meaningful-documentation The summary lists what counts as a literal.
   */
  public pushLiteral(token: ModuleToken): void {
    this.push(token, "operator");
  }

  /**
   * Take punctuation other than `}`.
   *
   * @param followsLineBreak Whether a line ended since the previous token.
   * @evidence contracts/common.md#principled-implementation Delimiters open and close frames, a colon is read by what it ends, and every other operator asks for a value.
   * @evidence contracts/common.md#clear-and-simple-design One switch names every character with a rule of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A closing delimiter without an opening one closes nothing.
   * @evidence contracts/common.md#meaningful-documentation The parameter states its meaning, and inline comments give the reason of each special case.
   */
  public pushPunct(value: string, followsLineBreak: boolean): void {
    const { frame, position } = this;
    const token: ModuleToken = { kind: "punct", value };
    switch (value) {
      case "{": {
        const brace = this.openingBrace();
        this.push(token, "statement");
        this.open(openFrame("brace", brace));
        return;
      }
      case "(": {
        const after = this.opensControlHeader() ? "statement" : "operator";
        this.push(token, "operand");
        this.open(openFrame("paren", { block: false, after }));
        return;
      }
      case ")":
        if (frame.kind === "paren") this.frames.pop();
        this.push(token, frame.kind === "paren" ? frame.after : "operator");
        return;
      case ";":
        frame.heads.length = 0;
        frame.inCase = false;
        frame.ternaries = 0;
        this.push(token, "statement");
        return;
      case "?":
        ++frame.ternaries;
        this.push(token, "operand");
        return;
      case ":":
        this.push(token, this.positionAfterColon());
        return;
      case "!":
        // Behind a value on the same line, `!` is the non-null assertion of
        // TypeScript, which leaves a value. Before one it is the negation.
        this.push(
          token,
          position === "operator" && !followsLineBreak ? "operator" : "operand",
        );
        return;
      case "]":
      case "++":
      case "--":
        this.push(token, "operator");
        return;
      default:
        this.push(token, "operand");
    }
  }

  /**
   * Take `}`, which ends a block, an object or the substitution of a template.
   *
   * What was left open inside ends with it, as in a source that is still being
   * typed.
   *
   * @returns Whether it ended a substitution, so that template text follows.
   * @evidence contracts/common.md#principled-implementation The frame it closes knows what follows, and the text of a template is no code.
   * @evidence contracts/common.md#clear-and-simple-design The caller learns only whether to go on with template text.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts One without an opening brace leaves the frames as they are, and the count of braces answers that without a search.
   * @evidence contracts/common.md#meaningful-documentation The prose covers unfinished source and the result.
   */
  public closeBrace(): boolean {
    let closed: IFrame | undefined;
    if (this.closable !== 0) {
      do closed = this.frames.pop()!;
      while (closed.kind === "paren");
      --this.closable;
    }
    if (closed?.kind === "template") return true;
    this.push({ kind: "punct", value: "}" }, closed?.after ?? "operator");
    return false;
  }

  /**
   * Enter the substitution of a template, behind its `${`.
   *
   * @evidence contracts/common.md#principled-implementation A substitution holds an expression, which begins with a value.
   * @evidence contracts/common.md#clear-and-simple-design It is a frame like every other delimiter, so nested templates need no second scan.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The code inside is read by the same rules as the code around it.
   * @evidence contracts/common.md#meaningful-documentation The summary names the place where it is called.
   */
  public openSubstitution(): void {
    this.open(openFrame("template", { block: false, after: "operator" }));
    this.before = this.position = "operand";
  }

  private get frame(): IFrame {
    return this.frames[this.frames.length - 1]!;
  }

  private push(token: ModuleToken, position: Position): void {
    this.tokens.push(token);
    this.before = this.position;
    this.position = position;
  }

  private open(frame: IFrame): void {
    this.frames.push(frame);
    if (frame.kind !== "paren") ++this.closable;
  }

  /** What a brace opens here, asked before it is taken. */
  private openingBrace(): Pick<IFrame, "block" | "after"> {
    const previous = this.tokens[this.tokens.length - 1];
    const { heads } = this.frame;
    const head = heads[heads.length - 1];
    // A type can end before a body: `(): void {` and `extends Base<T> {`.
    const behindVoid = wordOf(previous) === "void";
    if (
      head !== undefined &&
      (this.position === "operator" || behindVoid || isPunct(previous, ">"))
    ) {
      heads.pop();
      return {
        block: head.kind === "function",
        after: head.expression ? "operator" : "statement",
      };
    }
    const block =
      behindVoid ||
      // The body of an arrow function ends its expression.
      isPunct(previous, "=>") ||
      this.position === "statement" ||
      this.position === "operator";
    return { block, after: block ? "statement" : "operator" };
  }

  /** Whether the parenthesis that comes next holds the header of a statement. */
  private opensControlHeader(): boolean {
    const word = wordOf(this.tokens[this.tokens.length - 1]);
    return (
      word !== undefined &&
      (CONTROL_KEYWORDS.has(word) ||
        (word === "await" &&
          wordOf(this.tokens[this.tokens.length - 2]) === "for"))
    );
  }

  private positionAfterColon(): Position {
    const { frame } = this;
    const word = wordOf(this.tokens[this.tokens.length - 1]);
    // `{ class: name }` names a property and announces no body.
    if (word !== undefined && isHeadKind(word)) frame.heads.pop();
    if (frame.ternaries !== 0) {
      --frame.ternaries;
      return "operand";
    }
    if (frame.inCase) {
      frame.inCase = false;
      return "statement";
    }
    // Behind a label or `default`, but not behind a property or annotation.
    return frame.block &&
      word !== undefined &&
      (word === "default" || this.before === "statement")
      ? "statement"
      : "operand";
  }
}

type Position = "statement" | "default" | "operand" | "operator";

/** A delimiter that is still open, or the source itself. */
interface IFrame {
  kind: "root" | "paren" | "brace" | "template";

  /** Whether statements stand directly in it. */
  block: boolean;

  /** The position behind its end. */
  after: Position;

  /** The heads in it whose body did not begin yet, innermost last. */
  heads: IHead[];

  /** Whether a `case` in it still waits for its colon. */
  inCase: boolean;

  /** The `?` in it that still wait for their colon. */
  ternaries: number;
}

interface IHead {
  kind: "class" | "function" | "interface";

  /** Whether it stands where a value is expected, and so is one. */
  expression: boolean;
}

function openFrame(
  kind: IFrame["kind"],
  props: Pick<IFrame, "block" | "after">,
): IFrame {
  return { kind, ...props, heads: [], inCase: false, ternaries: 0 };
}

function isHeadKind(word: string): word is IHead["kind"] {
  return word === "class" || word === "function" || word === "interface";
}

function isPunct(token: ModuleToken | undefined, value: string): boolean {
  return token?.kind === "punct" && token.value === value;
}

/** The text of a word that is no member name. */
function wordOf(token: ModuleToken | undefined): string | undefined {
  return token?.kind === "word" && !token.member ? token.value : undefined;
}

function positionAfterWord(word: string, position: Position): Position {
  if (word === "default") return "default";
  if (STATEMENT_KEYWORDS.has(word)) return "statement";
  if (OPERAND_KEYWORDS.has(word)) return "operand";
  return position === "operator" && TYPE_OPERATORS.has(word)
    ? "operand"
    : "operator";
}

const MEMBER_PUNCTUATION: ReadonlySet<string> = new Set([".", "?.", "#"]);

/** Their parenthesis is no value, and a statement follows it. */
const CONTROL_KEYWORDS: ReadonlySet<string> = new Set([
  "if",
  "while",
  "for",
  "with",
  "switch",
  "catch",
]);

/** A statement follows them at once. */
const STATEMENT_KEYWORDS: ReadonlySet<string> = new Set([
  "else",
  "do",
  "try",
  "finally",
  "catch",
]);

/** A value follows them. Behind any other word, such as `this`, one ended. */
const OPERAND_KEYWORDS: ReadonlySet<string> = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "extends",
  "yield",
  "await",
  "case",
  "throw",
]);

/** A type follows them, which can be an object type. */
const TYPE_OPERATORS: ReadonlySet<string> = new Set(["as", "satisfies", "is"]);
