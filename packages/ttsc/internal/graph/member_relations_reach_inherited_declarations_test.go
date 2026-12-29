package graph

import "testing"

// TestMemberRelationsReachInheritedDeclarations verifies a member is related to
// the declaration its base type inherits, where that is a member of a class or
// an interface of the workspace.
//
// A trace from an abstract declaration to its implementation follows these
// edges. The heritage clause can name a type that declares nothing itself.
//
//  1. Implement an interface that only extends another one.
//  2. Implement types whose members come from a library, from an object literal
//     and from a mapped type.
//  3. Require the two relations of the first class, and no other.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program, and the complete list of its member relations is read.
// @evidence contracts/testing.md#independent-expectations The interface that declares each member is written in the fixture. The three other bases declare none in the workspace's classes and interfaces.
// @evidence contracts/testing.md#distinguishing-cases All four classes satisfy their base, so only the place of the inherited declaration tells them apart.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestMemberRelationsReachInheritedDeclarations(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": `interface Root {
  execute(): void;
  label: string;
}
interface Child extends Root {}
export class Worker implements Child {
  execute(): void {}
  label = "worker";
}

interface Later extends PromiseLike<string> {}
export class Thenable implements Later {
  then = undefined as never;
}

const shape = { size: 1 };
type Shape = typeof shape;
export class Sized implements Shape {
  size = 2;
}

type Named = { [Key in "title"]: string };
export class Mapped implements Named {
  title = "mapped";
}
`})
  requireList(t, "member relations", fixture.edges("implements", "overrides"), []string{
    "Mapped implements Named",
    "Sized implements Shape",
    "Thenable implements Later",
    "Worker implements Child",
    "Worker.execute implements Root.execute",
    "Worker.label implements Root.label",
  })
}
