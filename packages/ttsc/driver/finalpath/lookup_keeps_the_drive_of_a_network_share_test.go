package finalpath

import (
  "errors"
  "slices"
  "strings"
  "testing"
)

// TestLookupKeepsTheDriveOfANetworkShare verifies a physical path on a mapped
// drive is named below the drive, and every other answer stays as the system
// gave it (samchon/ttsc#3717).
//
// Windows answers for such a file by its server. TypeScript opens no path that
// names one, and a loader's temporary directory was refused because its volume
// differed from the volume of the config.
//
//  1. Declare a machine: a drive mapped to a folder of a share, links on it, a
//     local link to a share and a local link to a drive.
//  2. Look up paths by each kind of name and compare the answer and the folders
//     the system was asked about.
//  3. Look up a missing path and expect its error.
//
// @evidence contracts/testing.md#behavioral-verification Calls the lookup that Of runs, with a declared table in place of the native call, and compares its answers.
// @evidence contracts/testing.md#independent-expectations The table states which share each name stands for, and each expected path is authored from it. Opening the expected path on that machine reaches the same file.
// @evidence contracts/testing.md#distinguishing-cases The mapped folder has a sibling with its name as a prefix, a link leaves the mapped folder, a share answers in another letter case, a folder is closed, and a local path must cost one question.
// @evidence contracts/testing.md#execution-ownership This Go unit runs in-process on every platform and opens nothing. No unit maps a real drive, since that crosses the network; watch-compiler-incremental-state does.
func TestLookupKeepsTheDriveOfANetworkShare(t *testing.T) {
  t.Parallel()
  machine := map[string]string{
    `C:\`:                      `C:\`,
    `C:\project`:               `C:\project`,
    `C:\links`:                 `C:\links`,
    `C:\links\share`:           `\\server\team\work`,
    `C:\links\share\a.ts`:      `\\server\team\work\a.ts`,
    `C:\links\drive`:           `D:\project`,
    `Z:\`:                      `\\server\team\work`,
    `Z:\project`:               `\\server\team\work\project`,
    `z:\PROJECT`:               `\\server\team\work\project`,
    `Z:\project\linked`:        `\\server\team\work\store\item`,
    `Z:\project\linked\a.ts`:   `\\server\team\work\store\item\a.ts`,
    `Z:\project\outside`:       `\\server\team\workshop`,
    `Z:\project\outside\a.ts`:  `\\server\team\workshop\a.ts`,
    `Z:\project\local`:         `D:\project`,
    `Y:\`:                      `\\SERVER\Team\`,
    `Y:\work\a.ts`:             `\\server\team\work\a.ts`,
    `X:\closed\a.ts`:           `\\server\team\closed\a.ts`,
    `\\server\team\work\a.ts`:  `\\server\team\work\a.ts`,
    `\\?\UNC\server\team\work`: `\\server\team\work`,
    `\\?\Z:\project`:           `\\server\team\work\project`,
    `Z:/project/linked`:        `\\server\team\work\store\item`,
  }
  missing := errors.New("missing")
  for _, row := range []struct {
    name, path, want string
    asked            []string
  }{
    {"a local folder", `C:\project`, `C:\project`, []string{`C:\project`}},
    {"a link to another drive", `C:\links\drive`, `D:\project`, []string{`C:\links\drive`}},
    {"a mapped drive", `Z:\`, `Z:\`, nil},
    {"a folder on it", `Z:\project`, `Z:\project`, []string{`Z:\project`, `Z:\`}},
    {"another letter case", `z:\PROJECT`, `Z:\project`, nil},
    {"a link within the drive", `Z:\project\linked`, `Z:\store\item`, nil},
    {"a file below that link", `Z:\project\linked\a.ts`, `Z:\store\item\a.ts`, nil},
    {"slashes", `Z:/project/linked`, `Z:\store\item`, nil},
    {"a link that leaves the drive", `Z:\project\outside\a.ts`, `Z:\project\outside\a.ts`, nil},
    {"a link to a local folder", `Z:\project\local`, `D:\project`, []string{`Z:\project\local`}},
    {"a share answered in another case", `Y:\work\a.ts`, `Y:\work\a.ts`, nil},
    {"folders closed to the user", `X:\closed\a.ts`, `X:\closed\a.ts`, nil},
    {"a local link to a share", `C:\links\share\a.ts`, `C:\links\share\a.ts`, nil},
    {"an extended path", `\\?\Z:\project`, `Z:\project`, nil},
    {"the share itself", `\\server\team\work\a.ts`, `\\server\team\work\a.ts`, []string{`\\server\team\work\a.ts`}},
    {"the extended share", `\\?\UNC\server\team\work`, `\\server\team\work`, []string{`\\?\UNC\server\team\work`}},
  } {
    var asked []string
    got, err := lookup(row.path, func(path string) (string, error) {
      asked = append(asked, path)
      if answer, found := machine[path]; found {
        return answer, nil
      }
      return "", missing
    })
    if err != nil || got != row.want {
      t.Errorf("%s: %q lies at %q, want %q: %v", row.name, row.path, got, row.want, err)
    }
    if row.asked != nil && !slices.Equal(asked, row.asked) {
      t.Errorf("%s: asked about %s, want %s", row.name, strings.Join(asked, ", "), strings.Join(row.asked, ", "))
    }
  }
  if got, err := lookup(`Z:\absent`, func(string) (string, error) { return "", missing }); got != "" || !errors.Is(err, missing) {
    t.Errorf("a missing path lies at %q: %v", got, err)
  }
}
