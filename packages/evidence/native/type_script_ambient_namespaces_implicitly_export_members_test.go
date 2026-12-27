package evidence

import (
  "sort"
  "strings"
  "testing"
)

/**
 * Verifies ambient visibility: a declaration file that is a module and an
 * ambient namespace export every declaration until one of them lists exports.
 *
 * The compiler exports unmarked declarations of an ambient body that holds no
 * export declaration and no export assignment. With either one, `export {}`
 * included, it exports only what the body marks or lists.
 *
 *  1. Parse a declaration file and namespaces that list no export.
 *  2. Parse the same shapes with `export {}`, global augmentations and a file
 *     that is no module.
 *  3. Assert the exact public type, property, and function inventory.
 *
 * @evidence contracts/testing.md#behavioral-verification parseTypeScriptInventory reads four authored files, and their units together must equal the authored list.
 * @evidence contracts/testing.md#independent-expectations The list follows the export context of the TypeScript binder: ambient, and without an export declaration or assignment. Augmentations of the global scope and of other modules never join it.
 * @evidence contracts/testing.md#distinguishing-cases Each implicit export stands beside the same declaration behind `export {}`, beside an ordinary namespace, and in a declaration file that is no module. Every one of these keeps its unmarked members out.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptAmbientNamespacesImplicitlyExportMembers runs as a Go unit entry in the native package. It parses authored strings in process and reads no file.
 */
func TestTypeScriptAmbientNamespacesImplicitlyExportMembers(t *testing.T) {
  declaration := parseTypeScriptInventory(t, "src/contracts.d.ts", `
export namespace Ambient {
  interface Input {
    id: string;
    method(): void;
  }
  type Options = {
    enabled: boolean;
  };
  function execute(): void;
  const state: string;
  namespace Nested {
    function work(): void;
    const active: boolean;
  }
  class Service {
    run(): void;
    static create(): void;
    callback: () => void;
    protected hidden(): void;
  }
}

declare namespace Unmarked {
  function reached(): void;
}

declare global {
  interface Window { evidence: string; }
}

declare module "other" {
  interface Augmented { id: string; }
}
`)
  listed := parseTypeScriptInventory(t, "src/listed.d.ts", `
export namespace Listed {
  function kept(): void;
  export function marked(): void;
  export {};
}

declare namespace Withheld {
  function hidden(): void;
}

export {};
`)
  script := parseTypeScriptInventory(t, "src/globals.d.ts", `
declare namespace Global {
  function hidden(): void;
}
`)
  declared := parseTypeScriptInventory(t, "src/declared.ts", `
export declare namespace Declared {
  interface Input { id: string; }
  function run(): void;
  const state: string;
}

export namespace Ordinary {
  interface Hidden {}
  function hidden(): void;
  const hiddenState = 0;
  export interface Visible {}
  export function visible(): void;
  export const state = 1;
}
`)
  units := []string{}
  for _, inventory := range []*artifactInventory{declaration, listed, script, declared} {
    for _, unit := range inventory.Units {
      units = append(units, unit.Symbol+":"+unit.Target)
    }
  }
  sort.Strings(units)
  want := []string{
    "function:Ambient.Input.method",
    "function:Ambient.Nested.work",
    "function:Ambient.Service.create",
    "function:Ambient.Service.prototype.callback",
    "function:Ambient.Service.prototype.run",
    "function:Ambient.execute",
    "function:Declared.run",
    "function:Listed.marked",
    "function:Ordinary.visible",
    "function:Unmarked.reached",
    "property:Ambient.Input.id",
    "property:Ambient.Nested.active",
    "property:Ambient.Options.enabled",
    "property:Ambient.state",
    "property:Declared.Input.id",
    "property:Declared.state",
    "property:Ordinary.state",
    "type:Ambient",
    "type:Ambient.Input",
    "type:Ambient.Nested",
    "type:Ambient.Options",
    "type:Ambient.Service",
    "type:Declared",
    "type:Declared.Input",
    "type:Listed",
    "type:Ordinary",
    "type:Ordinary.Visible",
    "type:Unmarked",
  }
  sort.Strings(want)
  if strings.Join(units, "\n") != strings.Join(want, "\n") {
    t.Fatalf(
      "ambient namespace units:\n%s\nwant:\n%s",
      strings.Join(units, "\n"),
      strings.Join(want, "\n"),
    )
  }
}
