// kube-pod-annotate — annotate a deployment, statefulset or pod, guarded. The flow is shared with
// kube-pod-label in ui/kube-metadata-tool.ts.

import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage, logError } from "../lib/core/logging.ts";
import { EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { toolCli } from "../lib/core/cli.ts";
import { METADATA_OPTIONS, runMetadataTool } from "../lib/ui/kube-metadata-tool.ts";

assertNodeFloor();

let cli;
try {
  cli = toolCli({ name: "kube-pod-annotate", version: "1.0.0", argv: process.argv.slice(2), noDryRun: true, options: METADATA_OPTIONS });
} catch (err) {
  logError(errorMessage(err));
  console.error("Use --help for usage information");
  process.exit(EXIT_MISUSE);
}
await runMetadataTool("annotate", cli);
