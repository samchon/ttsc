package evidence

import "testing"

/**
 * Verifies a link to a declaration that is no unit names what keeps it out.
 *
 * The author repairs the source or the link by this message. A declaration that
 * is exported must never be called unexported, and one that is not there must
 * not be called unsupported.
 *
 * 1. Give each row one module and a link into it.
 * 2. Run the graph rule and require the cause in one diagnostic.
 * 3. Ask for a module that no file holds.
 *
 * @evidence contracts/testing.md#behavioral-verification Each row runs the graph rule over a Markdown link and compares the diagnostic of that link. diagnoseFileLinkTarget answers for the missing file.
 * @evidence contracts/testing.md#independent-expectations The rows state the cause that the source shows: the export syntax, the kind of the member and its modifiers.
 * @evidence contracts/testing.md#distinguishing-cases One enum is exported by its modifier, by a list, as a default, inside namespaces, and by an ambient body that marks nothing, and once not at all. A getter is an accessor in an interface and in a type alias. A static getter does not answer for an instance member.
 * @evidence contracts/testing.md#execution-ownership TestFileLinksNameWhatKeepsADeclarationOut is a Go unit entry over files in memory.
 */
func TestFileLinksNameWhatKeepsADeclarationOut(t *testing.T) {
  const unsupported = "the declaration form is not supported by the evidence unit model"
  const unexported = "the declaration is not exported"
  const accessor = "accessors are not evidence units"
  for _, row := range []struct{ source, target, want string }{
    {"export enum Level {}", "Level", unsupported},
    {"enum Level {}\nexport { Level };", "Level", unsupported},
    {"enum Level {}\nexport default Level;", "default", unsupported},
    {"export namespace Space { export enum Level {} }", "Space.Level", unsupported},
    {"export namespace Space { enum Level {}\nexport { Level }; }", "Space.Level", unsupported},
    {"export namespace Outer.Space { export enum Level {} }", "Outer.Space.Level", unsupported},
    {"export declare namespace Space { enum Level {} }", "Space.Level", unsupported},
    {"export namespace Space { enum Level {} }", "Space.Level", unexported},
    {"export namespace Outer.Space { enum Level {} }", "Outer.Space.Level", unexported},
    {"export declare namespace Space { enum Level {}\nexport {}; }", "Space.Level", unexported},
    {"declare module \"pkg\" {}", "[\"pkg\"]", unexported},
    {"const local = 1;", "local", "'local' is a local binding, not a public export of this module"},
    {"export { ghost };", "ghost", "the export is not a supported type, function, or property unit"},
    {"export interface Shape { get size(): number; }", "Shape.size", accessor},
    {"export type Shape = { get size(): number };", "Shape.size", accessor},
    {"export class Shape { get size(): number { return 1; } }", "Shape.prototype.size", accessor},
    {"export class Shape { static get size(): number { return 1; } }", "Shape.prototype.size", "no addressable member 'prototype.size'"},
    {"export interface Shape { (): void; [key: string]: unknown; [Symbol.iterator]: unknown; }", "Shape.size", "no addressable member 'size'"},
    {"export interface Shape { size: number; }", "Shape.size.unit", "no addressable member 'size.unit'"},
    {"export type Shape = string;", "Shape.size", "no addressable member 'size'"},
    {"export namespace Outer.Space {}", "Outer.Other.Level", "no addressable member 'Other.Level'"},
  } {
    messages := runIndexRule(t, map[string]string{
      "src/example.ts": "export interface Whole {}\n" + row.source + "\n",
      "docs/review.md": "## Review\n<!-- @link ../src/example.ts#" + row.target + " Reviews this target. -->\n",
    }, `{"claims":[{"type":"markdown","files":["docs/review.md"],"symbol":"h2","reference":{"type":"typescript","files":["src/example.ts"],"symbol":"type"}}]}`)
    if countProblemsContaining(messages, row.want) != 1 {
      t.Errorf("%s of %q: %q, want %q", row.target, row.source, messages, row.want)
    }
  }

  project := newMemoryProject("", nil)
  loader := newTypeScriptLoader(project.root, nil, project.inputReader())
  if got := diagnoseFileLinkTarget(loader, "src/absent.ts", []string{"Level"}, ""); countProblemsContaining([]string{got}, "Unreadable TypeScript evidence target: ") != 1 {
    t.Errorf("an absent file: %q", got)
  }
}
