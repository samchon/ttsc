package driver_test

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewriteExcludesSourceOwnedHelperDeclaration Verifies a variable the
// source declares never stands for an import, however much it looks like one.
//
// A source may write the emitter's own forms, `require` alone or inside
// `__importDefault`, under a numbered name. Those calls belong to the author.
//
// The removed option esModuleInterop:false is set on purpose. The pinned
// compiler still keeps interop on, and the driver must hand the option through
// as written.
//
//  1. Load a source with both forms beside a real default import.
//  2. Register two rewrites of the imported call, in order.
//  3. Require both replacements and both authored calls in the script on disk.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram keeps the parsed option, and EmitAll writes the script whose declarations, authored calls and exports are checked.
// @evidence contracts/testing.md#independent-expectations Authored names tell the source's own calls from the imported ones; the replacements are literals of this case.
// @evidence contracts/testing.md#distinguishing-cases A bare require and a wrapped one name the same module as the import and stand before it; two ordered calls follow.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project in process; the end-to-end suite owns running emitted modules in Node.
func TestDriverRewriteExcludesSourceOwnedHelperDeclaration(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "strict": true,
    "esModuleInterop": false
  },
  "files": ["index.ts", "plugin.ts"]
}
`)
  writeProjectFile(t, root, "plugin.ts", `export default {
  make(input: string): string {
    return "plugin:" + input;
  }
};
`)
  writeProjectFile(t, root, "index.ts", `declare function require(path: string): {
  default: { make(input: string): string };
};
function __importDefault<T>(value: T): T {
  return value;
}
const plugin_98 = require("./plugin");
const plugin_99 = __importDefault(require("./plugin"));
import plugin from "./plugin";
export const bare = plugin_98.default.make("bare");
export const helper = plugin_99.default.make("helper");
export const first = plugin.make("first");
export const second = plugin.make("second");
`)

  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()
  if !prog.TSProgram.Options().ESModuleInterop.IsFalse() {
    t.Fatalf("parsed ESModuleInterop = %v, want explicit false", prog.TSProgram.Options().ESModuleInterop)
  }
  file := prog.SourceFile(filepath.Join(root, "index.ts"))
  if file == nil {
    t.Fatal("SourceFile did not find index.ts")
  }
  rewrites := driver.NewRewriteSet()
  for _, replacement := range []string{`"rewritten-first"`, `"rewritten-second"`} {
    rewrites.Add(driver.Rewrite{File: file, RootName: "plugin", Method: "make", Replacement: replacement, ConsumeParens: true})
  }
  _, emitDiags, err := prog.EmitAll(rewrites, nil)
  if err != nil {
    t.Fatal(err)
  }
  if len(emitDiags) != 0 {
    t.Fatalf("unexpected emit diagnostics: %#v", emitDiags)
  }
  js := readFileForTest(t, filepath.Join(root, "bin", "index.js"))
  for _, want := range []string{
    `const plugin_1 = __importDefault(require("./plugin"));`,
    `exports.bare = plugin_98.default.make("bare");`,
    `exports.helper = plugin_99.default.make("helper");`,
    `exports.first = "rewritten-first";`,
    `exports.second = "rewritten-second";`,
  } {
    if !strings.Contains(js, want) {
      t.Errorf("the script lacks %s\n%s", want, js)
    }
  }
}
