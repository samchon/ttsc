package graph

import "testing"

// TestNodeIDsTellABackslashNameFromAUNCPath verifies a declaration whose name
// starts with a backslash is read back, and so is a module of a UNC share.
//
// An older id holds a UNC path unquoted, and its two backslashes look like one
// quoted backslash. The reader took every name that starts so for such a path,
// and each further encoding doubled the backslash again (samchon/ttsc#2919).
//
//  1. Read a declaration name with one, two and a mere inner backslash.
//  2. Read the module id of a UNC file in the quoted and in the older spelling.
//  3. Require the authored parts, and the same id when a quoted one is written
//     again.
//
// @evidence contracts/testing.md#behavioral-verification parseNodeID must return the authored path and name of each id, and nodeID must write a quoted id back unchanged.
// @evidence contracts/testing.md#independent-expectations The documented grammar quotes a backslash by another one, and an older id has none quoted. Both spellings are written out.
// @evidence contracts/testing.md#distinguishing-cases The same two leading backslashes stand in a declaration, in a module and in a path, quoted and unquoted.
// @evidence contracts/testing.md#execution-ownership Authored strings pass through the codec alone. No file, Program or process is involved.
func TestNodeIDsTellABackslashNameFromAUNCPath(t *testing.T) {
  const share = `\\server\share\main.ts`
  for _, item := range []struct {
    id, path, name string
    kind           NodeKind
    older          bool
  }{
    {id: `src/main.ts#\\d:variable`, path: "src/main.ts", name: `\d`, kind: NodeVariable},
    {id: `src/main.ts#\\\\d:method`, path: "src/main.ts", name: `\\d`, kind: NodeMethod},
    {id: `src/main.ts#a.\\d:variable`, path: "src/main.ts", name: `a.\d`, kind: NodeVariable},
    {id: `\\\\server\\share\\main.ts#\\d:variable`, path: share, name: `\d`, kind: NodeVariable},
    {id: `\\\\server\\share\\main.ts#\\\\server\\share\\main.ts:module`, path: share, name: share, kind: NodeModule},
    {id: `\\server\share\main.ts#\\server\share\main.ts:module`, path: share, name: share, kind: NodeModule, older: true},
    {id: `\\server\share\main.ts#main:function`, path: share, name: "main", kind: NodeFunction, older: true},
  } {
    parts, ok := parseNodeID(item.id)
    if want := (nodeIDParts{path: item.path, name: item.name, kind: item.kind}); !ok || parts != want {
      t.Errorf("%s reads as %+v, %t; want %+v", item.id, parts, ok, want)
    }
    if written := nodeID(item.path, item.name, item.kind); !item.older && written != item.id {
      t.Errorf("%+v is written as %s, want %s", item, written, item.id)
    }
  }
}
