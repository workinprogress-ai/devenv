// ui/kube-mutation.ts — the two steps every kube-* tool that changes a cluster shares: resolve the
// namespace or stop, resolve a name fragment to one resource or stop, then show what will happen and
// confirm or stop. A tool that mutates calls these
// so its refusals, exit codes and confirmation lines read the same as every other tool's.

import { logError } from "../core/logging.ts";
import { EXIT_CONFLICT, EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../core/exit-codes.ts";
import { KUBE_CONFIRM_DECLINED_STATUS, resolveNamespace, resolveSingleMatch, type ListOptions } from "../domain/kube/kube.ts";
import { confirm } from "./prompts.ts";

/** Resolve the namespace argument to exactly one namespace; an unreachable cluster, an ambiguous
 * fragment or a fragment that matches nothing ends the process with a message. */
export function resolveNamespaceOrExit(nsInput: string): string {
  const resolution = resolveNamespace(nsInput);
  if (resolution.kind === "unreachable") {
    logError(resolution.message);
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (resolution.kind === "ambiguous") {
    logError(`Namespace '${resolution.candidate}' is ambiguous — matches: ${resolution.matches.join(" ")}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  if (resolution.kind === "no-match") {
    logError(`No namespace matches '${resolution.candidate}' — available: ${resolution.available.join(" ")}`);
    process.exit(EXIT_GENERAL_ERROR);
  }
  return resolution.ns;
}

export interface MutationConfirmation {
  /** The change in one phrase naming the target and the context, e.g. "roll back deployment 'x' ... (context c)". */
  change: string;
  /** The `--yes` flag: the sanctioned non-interactive confirm. */
  assumeYes: boolean;
  /** Lines shown before the confirmation (a diff, the current state); the tool that has a preview supplies them. */
  preview?: readonly string[];
}

/** Print the preview, then confirm: `--yes` (printing one `confirmed:` line), the YES / FORCE_YES
 * environment variables, or an interactive prompt. A refusal ends the process: exit 2 when there is
 * no terminal and no `--yes`, exit 130 when the user declines at the prompt. Returns only when
 * the change is confirmed. */
export async function confirmMutationOrExit({ change, assumeYes, preview = [] }: MutationConfirmation): Promise<void> {
  for (const line of preview) console.log(line);
  if (assumeYes) {
    console.log(`confirmed: --yes ${change}`);
  }
  const confirmed =
    assumeYes || process.env.YES === "1" || process.env.FORCE_YES === "1"
      ? true
      : await confirm({ message: `Proceed to ${change}?`, fallback: false });
  if (confirmed) return;
  // The prompt needs a terminal on both ends; with output piped it never appeared, so nobody declined.
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    console.error(`Refusing to proceed without confirmation (use --yes for the sanctioned non-interactive confirm): ${change}`);
    process.exit(EXIT_MISUSE);
  }
  console.log("Aborted.");
  process.exit(KUBE_CONFIRM_DECLINED_STATUS);
}

/** Resolve a name fragment to exactly one resource: zero matches or a failed listing exit 2, several
 * matches exit 3 after listing them, so a partial name can never touch an unintended resource. */
export function resolveOneOrExit(listFn: (opts: ListOptions) => string[], opts: ListOptions): string {
  const match = resolveSingleMatch(listFn, opts);
  if (match.kind === "none") {
    logError(match.message);
    process.exit(EXIT_MISUSE);
  }
  if (match.kind === "ambiguous") {
    logError(`Pattern '${opts.filter ?? ""}' matches ${match.matches.length} resources — be more specific:`);
    console.error(match.matches.join("\n"));
    process.exit(EXIT_CONFLICT);
  }
  return match.name;
}
