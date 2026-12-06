#!/usr/bin/env node
// issue-comment-list.ts - List all comments on an issue with their IDs
// Version: 1.0.0
// Description: Returns each comment's numeric ID, author, timestamps, URL, and a body preview.
// Requirements: Node >= 23.6 (native type-stripping execution)
//
// Run via the depth-1 bash stub: `exec node "<resolved-src>.ts" "$@"`
//
// Output contract: one JSON object per line (default) or a pretty JSON array
// (--pretty). bodyPreview truncates at 256 chars with an ellipsis; --full
// swaps it for the complete body.

import { basename } from "node:path";
import {} from "node:fs";

import { EXIT_GENERAL_ERROR, EXIT_MISUSE } from "../lib/core/exit-codes.ts";
import { logError } from "../lib/core/logging.ts";
import { assertNodeFloor } from "../lib/core/node-floor.ts";
import { errorMessage } from "../lib/core/logging.ts";
import { toolCli, usageCommonFlags, usageEnvBlock } from "../lib/core/cli.ts";
import { checkTargetRepo, requireRepoTarget, providerRepoTarget } from "../lib/providers/provider-core.ts";
import { issuesComments } from "../lib/providers/facade/issues.ts";

assertNodeFloor();

const SCRIPT_VERSION = "1.0.0";
const SCRIPT_NAME = basename(process.argv[1] ?? "issue-comment-list.ts", ".ts");

function showUsage(): never {
  console.log(`Usage: ${SCRIPT_NAME} ISSUE_NUMBER [OPTIONS]

List all comments on an issue, including each comment's numeric ID and a
body preview. The numeric IDs can be passed to issue-comment-update to replace
a comment's body.

Arguments:
    ISSUE_NUMBER                Issue number to list comments for

Options:
${usageCommonFlags({ noDryRun: true })}
    --pretty                    Pretty-print as a JSON array (default: one object per line)
    --full                      Return complete body as "body" field instead of the
                                256-character "bodyPreview" truncation
    --repo OWNER/REPO           Override the target repository

Output Fields (per comment):
    id           Numeric comment ID (use with issue-comment-update)
    author       Login of the comment author
    createdAt    ISO 8601 creation timestamp
    updatedAt    ISO 8601 last-updated timestamp
    bodyPreview  First 256 characters of the comment body (omitted when --full is set)
    body         Complete comment body (only present when --full is set)
    url          Direct link to the comment

${usageEnvBlock()}

Examples:
    ${SCRIPT_NAME} 42
    ${SCRIPT_NAME} 42 --pretty
`);
  process.exit(0);
}

async function main(argv: string[]): Promise<number> {
  let issueNumber = "";
  let pretty = false;
  let full = false;
  let devenv = false;
  let repoOverride = "";
  try {
    const cli = toolCli({
      name: SCRIPT_NAME,
      version: SCRIPT_VERSION,
      argv,
      noDryRun: true,
      options: {
        pretty: { type: "boolean", default: false },
        full: { type: "boolean", default: false },
        repo: { type: "string" },
      },
    });
    if (cli.common.help) showUsage();
    pretty = cli.values["pretty"] === true;
    full = cli.values["full"] === true;
    devenv = cli.common.devenv;
    repoOverride = ((cli.values["repo"] as string | undefined) ?? "");
    for (const p of cli.positionals) {
      if (issueNumber === "") {
        if (!/^[0-9]+$/.test(p)) {
          logError(`Invalid issue number: ${p}`);
          console.error("Use --help for usage information");
          return EXIT_MISUSE;
        }
        issueNumber = p;
      } else {
        logError(`Unexpected argument: ${p}`);
        console.error("Use --help for usage information");
        return EXIT_MISUSE;
      }
    }
  } catch (err) {
    logError(errorMessage(err));
    console.error("Use --help for usage information");
    return EXIT_MISUSE;
  }

  if (issueNumber === "") {
    logError("Issue number is required");
    console.error("Use --help for usage information");
    return EXIT_MISUSE;
  }

  checkTargetRepo(devenv);

  const repo = requireRepoTarget(providerRepoTarget(repoOverride), "issue-comment-list", "issues");

  let raw: string;
  try {
    raw = await issuesComments(repo, Number.parseInt(issueNumber, 10));
  } catch (err) {
    logError(`Failed to fetch comments for issue #${issueNumber}: ${errorMessage(err)}`);
    return EXIT_GENERAL_ERROR;
  }

  type CommentRecord = {
    id?: unknown;
    body?: unknown;
    user?: { login?: unknown };
    created_at?: unknown;
    updated_at?: unknown;
    url?: unknown;
  };
  let comments: CommentRecord[];
  try {
    comments = JSON.parse(raw) as CommentRecord[];
  } catch {
    logError("Failed to parse issue comments");
    return EXIT_GENERAL_ERROR;
  }

  const shaped = comments.map((c) => {
    const body = typeof c.body === "string" ? c.body : "";
    const base: Record<string, unknown> = {
      id: typeof c.id === "number" ? c.id : null,
      author: typeof c.user?.login === "string" ? c.user.login : null,
      createdAt: c.created_at ?? null,
      updatedAt: c.updated_at ?? null,
    };
    if (full) {
      base["body"] = body;
    } else {
      base["bodyPreview"] = body.length > 256 ? body.slice(0, 256) + "…" : body;
    }
    base["url"] = c.url ?? null;
    return base;
  });

  if (pretty) {
    console.log(JSON.stringify(shaped, null, 2));
  } else {
    for (const item of shaped) console.log(JSON.stringify(item));
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    logError(errorMessage(err));
    process.exit(EXIT_GENERAL_ERROR);
  },
);
