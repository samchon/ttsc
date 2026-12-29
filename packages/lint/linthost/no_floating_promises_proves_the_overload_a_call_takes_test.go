package linthost

import (
  "encoding/json"
  "fmt"
  "slices"
  "strings"
  "testing"
)

// TestNoFloatingPromisesProvesTheOverloadACallTakes verifies a call on a union
// of a safe Promise and another type is reported unless the overload that
// TypeScript selects on the other type is proven to return no Promise.
//
// An overload wrongly taken for inapplicable hides the Promise it returns. One
// wrongly kept reports a call that discards a number.
//
//  1. Give each row a type beside the safe Promise and one call.
//  2. Lint all the rows in one Program that lists the safe Promise as known.
//  3. Compare the reported rows with the rows whose call can return a Promise.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on a checked Program and returns its findings.
// @evidence contracts/testing.md#independent-expectations The overload resolution of the TypeScript handbook decides which declaration each call takes, and its authored return type decides the row.
// @evidence contracts/testing.md#distinguishing-cases A call that skips a Promise overload stands beside one that takes it or whose choice stays open.
// @evidence contracts/testing.md#execution-ownership Every row shares one Program held in memory by the lint Go process.
func TestNoFloatingPromisesProvesTheOverloadACallTakes(t *testing.T) {
  const prelude = `export {};
declare const h: () => void;
declare const hs: Array<() => void>;
declare const load: () => Promise<void>;
declare const take: (e: number) => void;
declare const tagged: { (): void; tag: number };
declare const runner: { run(e?: unknown): number };
declare const count: number;
declare const none: { v: 1 } | undefined;
declare const anything: any;
declare function box<T>(v: T): { v: T };
declare function boxTag<T>(texts: TemplateStringsArray, v: T): { v: T };
declare function plain(): { v: number };
declare function plainTag(texts: TemplateStringsArray): { v: number };
declare class Box<T> { constructor(v: T); v: T; }
declare class Plain { v: number; }
type Handler = () => void;
type Overloaded = { (): void; (e: number): void };
type Method<T> = { run(e: unknown): T }["run"];
interface Tag { n: number }
interface Value { value: number }
interface Pair<A, B> { a: A; b: B }
interface Tree { value: number; child: Tree }
interface Merged { catch(a: () => void): number }
interface Merged { catch(a: () => void): number }
interface Split { catch(a: () => void): number }
interface Split { catch(a: () => void): Promise<void> }
interface Literal { catch(a: { v: 1 }): Promise<void>; catch(a: { v: number }): number }
interface Safe extends Promise<void> { catch: any }
`
  rows := []struct {
    typeParameters, branch, call string
    reported                     bool
  }{
    // The member that is called.
    {"", "{ catch(this: Date, a: () => void): Promise<void> }", "c.catch(h)", true},
    {"", "undefined", "c.catch(h)", true},
    {"", "undefined", "c?.catch(h)", false},
    {"", "{ catch?(a: () => void): number }", "c.catch(h)", true},
    {"", "{ catch?(a: () => void): number }", "c.catch?.(h)", false},
    {"", "{ catch: any }", "c.catch(h)", true},
    {"F extends () => number", "{ catch: F }", "c.catch()", false},

    // The number of arguments and type arguments.
    {"", "{ catch(a: () => void, b: number): Promise<void>; catch(a: () => void): number }", "c.catch(h)", false},
    {"", "{ catch(): Promise<void>; catch(a: () => void): number }", "c.catch(h)", false},
    {"", "{ catch(a: () => void): Promise<void>; catch<T>(a: () => void): T }", "c.catch<number>(h)", false},
    {"", "{ catch<T, U>(a: () => void): Promise<T | U>; catch<T>(a: () => void): T }", "c.catch<number>(h)", false},
    {"", "{ catch<T extends string>(a: () => void): Promise<T>; catch<T>(a: () => void): T }", "c.catch<number>(h)", false},
    {"", "{ catch(a: () => void): Promise<void> }", "c.catch(...hs)", true},

    // Several overloads that take the call.
    {"", "{ catch<T>(a: () => T): Promise<T>; catch<T>(a: () => T): T }", "c.catch(h)", true},
    {"", "{ catch(a: () => void, b?: number): Promise<void>; catch(a: () => void): number }", "c.catch(h)", true},
    {"", "{ catch(a: any): Promise<void>; catch(a: () => void): number }", "c.catch(h)", true},
    {"", "{ catch(a: Handler): Promise<void>; catch(a: () => void): number }", "c.catch(h)", true},
    {"", "Merged", "c.catch(h)", false},
    {"", "Split", "c.catch(h)", true},

    // What an argument infers.
    {"", "{ catch(a: any): number }", "c.catch(h)", false},
    {"", "{ catch<T>(a: any, b: () => T): T }", "c.catch(1, () => 2)", false},
    {"", "{ catch<T>(a: () => T, b: () => T): T }", "c.catch(() => 1, load)", true},
    {"", "{ catch<T>(a: () => number, b: () => T): T }", "c.catch(() => 1, () => \"a\")", false},
    {"", "{ catch<T = undefined>(a: () => void): T }", "c.catch(h)", false},
    {"", "{ catch<T = Promise<void>>(a: () => void): T }", "c.catch(h)", true},
    {"", "{ catch<T>(a: () => void): T }", "c.catch(h)", true},
    {"", "{ catch<T, U extends T = T>(a: () => T): U }", "c.catch(load)", true},
    {"", "{ catch<T>(a: T): T }", "c.catch(h)", false},
    {"", "{ catch<T>(a: T): T }", "c.catch(load())", true},
    {"V", "{ catch<T>(a: T): T }", "c.catch(null! as V)", true},
    {"K extends () => undefined", "{ catch<T>(a: () => T): T }", "c.catch(null! as K)", false},
    {"", "{ catch<T extends number>(a: T): Promise<T>; catch(a: () => void): number }", "c.catch(h)", false},
    {"", "{ catch<T>(a: T): Promise<T>; catch(a: (e: string) => void): number }", "c.catch((e) => {})", true},
    {"", "{ catch<T>(a: T): Promise<T>; catch<T>(a: () => void): T }", "c.catch<number>(h)", false},
    {"", "{ catch<T>(a: () => T): Promise<T> }", "c.catch(h)", true},
    {"V", "{ catch(a: () => void): V | undefined }", "c.catch(h)", true},

    // A parameter that takes no call.
    {"", "{ catch<T>(a: object): Promise<T>; catch(a: (e: string) => void): number }", "c.catch((e) => {})", true},
    {"", "{ catch<T>(a: object): T }", "c.catch<number>(h)", false},
    {"", "{ catch<T>(a: string): Promise<T>; catch(a: () => void): number }", "c.catch(h)", false},
    {"", "{ catch<T>(a: () => T): Promise<T>; catch(a: number): number }", "c.catch(1)", false},

    // A parameter that holds a type parameter.
    {"", "{ catch<T>(a: { value: T }): Promise<T>; catch(a: object): number }", "c.catch({ value: 1 } as Value)", true},
    {"", "{ catch<T>(a: Pair<string, { [K in keyof Tag]: T }>): Promise<T>; catch(a: object): number }", "c.catch(null! as Pair<string, Tag>)", true},
    {"", "{ catch<T>(a: keyof T): Promise<T>; catch(a: string): number }", "c.catch(\"a\")", true},
    {"", "{ catch<T>(a: { run(e: T): void }): Promise<T>; catch(a: object): number }", "c.catch(runner)", true},
    {"", "{ catch<T>(a: { run(): T }): Promise<T>; catch(a: object): number }", "c.catch(runner)", true},
    {"", "{ catch<T>(a: { run<U>(e: U): void }): Promise<T>; catch(a: object): number }", "c.catch(runner)", true},
    {"", "{ catch<T>(a: { [key: string]: T }): Promise<T>; catch(a: object): number }", "c.catch(null! as { [key: string]: number })", true},
    {"", "{ catch<T>(a: Pair<Tag, Tag>): T }", "c.catch<number>(null! as Pair<Tag, Tag>)", false},
    {"", "{ catch<T>(a: Tree): T }", "c.catch<number>(null! as Tree)", false},

    // The signature of a callback.
    {"", "{ catch(a: Overloaded): Promise<void>; catch(a: () => void): number }", "c.catch(() => {})", true},
    {"", "{ catch<T>(a: () => T): Promise<T>; catch(a: object): number }", "c.catch(null! as Overloaded)", true},
    {"", "{ catch(a: (...e: number[]) => void): Promise<void>; catch(a: () => void): number }", "c.catch(() => {})", true},
    {"", "{ catch<T>(a: (e: unknown) => T): Promise<T>; catch(a: object): number }", "c.catch(null! as (e: unknown) => e is string)", true},
    {"", "{ catch(a: { (): void; [key: string]: any }): Promise<void>; catch(a: () => void): number }", "c.catch(() => {})", true},
    {"", "{ catch<T>(a: (e: T) => void): Promise<T>; catch(a: object): number }", "c.catch(take)", true},
    {"", "{ catch<T>(a: Method<T>): Promise<T>; catch(a: object): number }", "c.catch(take)", true},

    // The properties of a callback.
    {"", "{ catch(a: { (): void; tag?: number }): number }", "c.catch(() => {})", false},
    {"", "{ catch<T>(a: { (): void; tag: T }): Promise<T>; catch(a: object): number }", "c.catch(tagged)", true},
    {"", "{ catch<T>(a: { (): T; tag: string }): Promise<T>; catch(a: object): number }", "c.catch(tagged)", false},
    {"", "{ catch<T>(a: { (): T; tag: number }): Promise<T>; catch(a: object): number }", "c.catch(h)", false},
    {"", "{ catch<T>(a: { (): T; tag: number }): Promise<T>; catch(a: object): number }", "c.catch(null! as { (): void; tag?: number })", false},
    {"", "{ catch<T>(a: { (): T; tag: number }): T }", "c.catch(tagged)", false},

    // The return of a callback.
    {"", "{ catch<T>(a: () => T): T }", "c.catch<void>(() => 1)", false},
    {"", "{ catch<T>(a: () => T): T }", "c.catch<number>(() => 1)", false},
    {"", "{ catch<T>(a: () => T): Promise<T>; catch<T>(a: () => unknown): T }", "c.catch<number>((): string => \"\")", false},
    {"", "{ catch<T>(a: () => T): Promise<T>; catch<T>(a: () => unknown): number }", "c.catch<1>(() => 1)", true},
    {"", "{ catch<T>(a: () => T): Promise<T>; catch<T>(a: () => unknown): number }", "c.catch<{ v: 1 }>(() => ({ v: 1 }))", true},
    {"", "{ catch<T extends string>(a: () => T): Promise<T>; catch(a: () => number): number }", "c.catch((): number => 1)", false},
    {"", "{ catch<T extends 1>(a: () => T): Promise<T>; catch(a: () => number): number }", "c.catch(() => 1)", true},
    {"", "{ catch<T extends object>(a: () => T): Promise<T>; catch(a: () => object): number }", "c.catch(() => ({}))", true},
    {"", "{ catch<T>(a: () => T[]): Promise<T>; catch(a: object): number }", "c.catch(null! as () => number[])", true},
    {"", "{ catch(a: () => string): Promise<void>; catch(a: () => number): number }", "c.catch((): number => 1)", false},
    {"", "{ catch(a: () => 1): Promise<void>; catch(a: () => number): number }", "c.catch(() => 1)", true},
    {"", "{ catch(a: () => { v: 1 }): Promise<void>; catch(a: () => object): number }", "c.catch(function () { return { v: 1 }; })", true},
    {"", "{ catch(a: () => Generator<1>): Promise<void>; catch(a: () => object): number }", "c.catch(function* () { yield 1; })", true},
    {"", "{ catch(a: () => number): number }", "c.catch(function () { return 1; })", false},

    // An argument whose type depends on the parameter.
    {"", "Literal", "c.catch(box(1))", true},
    {"", "Literal", "c.catch(box(1)!)", true},
    {"", "Literal", "c.catch(new Box(1))", true},
    {"", "Literal", "c.catch(boxTag`${1}`)", true},
    {"", "Literal", "c.catch(anything())", true},
    {"", "Literal", "c.catch(yield)", true},
    {"", "Literal", "c.catch(none || { v: 1 })", true},
    {"", "Literal", "c.catch(plain())", false},
    {"", "Literal", "c.catch(plain()!)", false},
    {"", "Literal", "c.catch(new Plain())", false},
    {"", "Literal", "c.catch(plainTag`a`)", false},
    {"", "{ catch(a: 1): Promise<void>; catch(a: number): number }", "c.catch(count + 1)", false},
  }
  var source strings.Builder
  source.WriteString(prelude)
  for index, row := range rows {
    typeParameters := row.typeParameters
    if typeParameters != "" {
      typeParameters = "<" + typeParameters + ">"
    }
    fmt.Fprintf(&source, "function* row%d%s(c: Safe | %s) { %s; }\n", index, typeParameters, row.branch, row.call)
  }
  _, _, findings := runRuleFindingsSnapshot(
    t,
    "typescript/no-floating-promises",
    source.String(),
    json.RawMessage(`{"allowForKnownSafePromises":[{"from":"file","name":"Safe"}]}`),
  )
  var lines []int
  for _, finding := range findings {
    lines = append(lines, strings.Count(source.String()[:finding.Pos], "\n"))
  }
  first := strings.Count(prelude, "\n")
  for index, row := range rows {
    if got := slices.Contains(lines, first+index); got != row.reported {
      t.Errorf("%s on %s: reported %t, want %t", row.call, row.branch, got, row.reported)
    }
  }
}
