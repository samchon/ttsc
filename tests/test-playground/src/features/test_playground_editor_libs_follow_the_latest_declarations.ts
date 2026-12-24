import assert from "node:assert/strict";

import {
  EditorExtraLibs,
  type IEditorLibTarget,
} from "../../../../packages/playground/src/react/internal/EditorExtraLibs";

/**
 * Verifies the editor holds exactly the latest declarations, whichever of the
 * two arrives first, and registers only what changed.
 *
 * Package declarations can load before Monaco does. When only a mounted editor
 * accepted them, the import stayed unresolved until another edit. Monaco also
 * starts its worker's program again after each registration, so an unchanged
 * file must not be registered twice.
 *
 * 1. Replace the map before an editor attaches, then attach one.
 * 2. Replace it by a map with one kept, one changed, one removed and one added
 *    file, by an equal copy, and attach the same editor again.
 * 3. Attach another editor, dispose, attach late, and replace once more.
 *
 * @evidence contracts/testing.md#behavioral-verification The ordered registrations and disposals that EditorExtraLibs sends to its target equal the literal log after each step, so a lost early map, a repeated registration or a declaration left behind changes the log.
 * @evidence contracts/testing.md#independent-expectations Each expected log follows from the authored maps: a removal or change ends the old registration, an addition or change starts one, and an equal file causes neither.
 * @evidence contracts/testing.md#distinguishing-cases A map before against after the editor, equal content in another object against changed content, the same against another editor, and attaching against replacing after disposal.
 * @evidence contracts/testing.md#execution-ownership This unit drives the registry with recorded targets in process; Monaco, React and a browser do not run.
 */
export function test_playground_editor_libs_follow_the_latest_declarations(): void {
  const log: string[] = [];
  const target = (editor: string): IEditorLibTarget => ({
    addExtraLib: (content, file) => {
      log.push(`${editor} +${file}=${content}`);
      return { dispose: () => void log.push(`${editor} -${file}=${content}`) };
    },
  });
  const take = (): string[] => log.splice(0);
  const libs = new EditorExtraLibs();
  const first = target("first");

  libs.replace({ old: "0" });
  libs.replace({ kept: "1", changed: "1", removed: "1" });
  assert.deepEqual(take(), []);
  libs.attach(first);
  assert.deepEqual(take(), [
    "first +kept=1",
    "first +changed=1",
    "first +removed=1",
  ]);

  const latest = { kept: "1", changed: "2", added: "1" };
  libs.replace(latest);
  assert.deepEqual(take(), [
    "first -changed=1",
    "first -removed=1",
    "first +changed=2",
    "first +added=1",
  ]);
  libs.replace({ ...latest });
  libs.attach(first);
  assert.deepEqual(take(), []);

  libs.attach(target("second"));
  assert.deepEqual(take(), [
    "first -kept=1",
    "first -changed=2",
    "first -added=1",
    "second +kept=1",
    "second +changed=2",
    "second +added=1",
  ]);

  libs.dispose();
  assert.deepEqual(take(), [
    "second -kept=1",
    "second -changed=2",
    "second -added=1",
  ]);
  libs.attach(first);
  assert.deepEqual(take(), [], "a closed editor installs nothing");
  libs.replace({ kept: "1" });
  assert.deepEqual(take(), ["first +kept=1"]);
}
