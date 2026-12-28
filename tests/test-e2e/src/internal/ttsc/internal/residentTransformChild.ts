import type { ResidentTransformProcess } from "../../../../../../packages/ttsc/src/compiler/internal/ResidentTransformProcess";
import type { StartedChild } from "../../../../../../packages/ttsc/src/system/process/StartedChild";

/**
 * The actual child behind a resident transform client.
 *
 * The client keeps its child private. A test needs it to join the real process
 * and to write to its pipe, never to learn what a reply or a queue holds. The
 * type of the source names both members, so a move of either fails the type
 * check instead of the run.
 *
 * @param client An instance of the built `ResidentTransformProcess`.
 */
export function residentTransformChild(client: object): StartedChild {
  return (client as ResidentTransformProcess)["host"]["options"].child;
}
