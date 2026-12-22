/**
 * Name of the shared compile store below the per-user state directory
 * (`userStateDirectory`). It names no process, so every session of the user
 * finds what an earlier one compiled (samchon/ttsc#1483).
 */
export const SHARED_COMPILE_STORE = "shared";
