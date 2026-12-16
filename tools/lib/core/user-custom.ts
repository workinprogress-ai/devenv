// user-custom.ts — where the user's personal startup and bootstrap hooks live. They are machine-local, so they sit under
// .runtime/ and leave .devcontainer/ read-only. The fork's own org-custom-* hooks stay in .devcontainer/ (they are committed).
import { join } from "node:path";

/** The directory holding the user's personal hooks. */
export const userCustomDir = (root: string): string => join(root, ".runtime", "user-custom");

/** The user's startup hook, run by startup.sh each time VS Code starts. */
export const userCustomStartup = (root: string): string => join(userCustomDir(root), "user-custom-startup.sh");

/** The user's bootstrap hook, run by the custom-bootstrap setup step. */
export const userCustomBootstrap = (root: string): string => join(userCustomDir(root), "user-custom-bootstrap.sh");
