import type { BatchWorkspace } from "./BatchWorkspace";

/** The fixture, launcher and retention authority for a runtime contract. */
export type RuntimeBoundaryWorkspace = Pick<
  BatchWorkspace.Workspace,
  "root" | "cache" | "installedTtsx"
> & { retain?: (reason: string) => void };
