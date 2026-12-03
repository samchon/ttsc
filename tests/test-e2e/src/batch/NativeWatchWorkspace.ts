import type { BatchWorkspace } from "./BatchWorkspace";

/** A shared CLI graph or an independent watch fixture and its retention owner. */
export type NativeWatchWorkspace =
  | BatchWorkspace.Workspace
  | { root: string; cache: string; retain(reason: string): void };
