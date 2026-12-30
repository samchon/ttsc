package graph

import (
  "strconv"
  "strings"
  "testing"
)

// TestPublicMembersNameWhatOtherFilesReach verifies the public identity of a
// file holds the node of every member another file reaches through its types.
//
// The server projects a file again when this answer changes. A member that is
// missing from it could move without the files that use it.
//
//  1. Export members through a default expression, a union, an index signature,
//     a namespace that exports itself, and a class expression of another file.
//  2. Walk a script, whose top-level names need no export.
//  3. Require each member's id, and none of a class another file declares by
//     name.
//  4. Bound the surface below its size, and require the text of the file.
//
// @evidence contracts/testing.md#behavioral-verification PublicMemberIdentities runs over the files of one authored Program, and the ids in its answers are searched.
// @evidence contracts/testing.md#independent-expectations Each id is composed from the member's declaration in the fixture. A declaration file prints a named class by its name and an unnamed one by its members.
// @evidence contracts/testing.md#distinguishing-cases Made and Named have the same member in the same other file, and only the one without a name exposes it.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestPublicMembersNameWhatOtherFilesReach(t *testing.T) {
  fixture := buildSources(t, map[string]string{
    "main.ts": `import { Made, Named } from "./other";
const hidden = { inside(): void {} };
function make() { return hidden; }
export default make();
interface Left { left(): void }
interface Right { right(): void }
export declare const either: Left | Right;
interface Entry { open(): void }
export declare const table: { [key: string]: Entry };
export namespace Self {
  export import Again = Self;
  export const box = { again(): void {} };
}
export const made = new Made();
export const named = new Named();
`,
    "other.ts": `export const Made = class { press(): void {} };
export class Named { press(): void {} }
`,
    "script.ts": `const loose = { reach(): void {} };
`,
  })
  main := sourceFile(t, fixture.prog, "main.ts")
  public := PublicMemberIdentities(fixture.prog, main)
  script := PublicMemberIdentities(fixture.prog, sourceFile(t, fixture.prog, "script.ts"))
  for _, row := range []struct {
    answer, file, name string
    want               bool
  }{
    {public, "main.ts", "hidden.inside", true},
    {public, "main.ts", "Left.left", true},
    {public, "main.ts", "Right.right", true},
    {public, "main.ts", "Entry.open", true},
    {public, "main.ts", "Self.box.again", true},
    {public, "other.ts", "Made.press", true},
    {public, "other.ts", "Named.press", false},
    {script, "script.ts", "loose.reach", true},
  } {
    id := fixture.id(t, row.file, row.name, NodeMethod)
    if got := strings.Contains(row.answer, strconv.Quote(id)); got != row.want {
      t.Errorf("%s is named: %v, want %v in\n%s", id, got, row.want, row.answer)
    }
  }
  if bounded := publicMemberIdentities(fixture.prog, main, 2); bounded != main.Text() {
    t.Errorf("a surface of more than two types answered %q, want the text of the file", bounded)
  }
}
