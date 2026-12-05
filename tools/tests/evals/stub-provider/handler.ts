// The eval stub provider's brain: a pure function from one `gh` invocation to a result. The real GitHub
// provider code (tools/lib/providers/github) runs unchanged and ends up calling `gh`; in an eval fixture
// the `gh` on PATH is the shim that runs this handler instead, so no tracker is ever reached and the
// real verbs, repo targeting and error paths are what the agent exercises.
//
// Scope is exactly the verbs the eval fixtures use. Anything else is refused loudly (`aborted`), never
// answered with a made-up success, because a stub that quietly accepts an unknown call would hide an agent
// reaching for something the fixture did not plan for.

export interface StubIssue {
  number: number;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED";
  labels: string[];
  comments: Array<{ id: number; body: string; author: string }>;
}

export interface StubState {
  /** The repository `gh` resolves when a call names none (gh's working-directory inference). */
  defaultRepo: string;
  repos: Record<string, { issues: StubIssue[] }>;
}

export interface GhCall {
  argv: string[];
  /** The text piped to stdin. */
  input?: string;
  /** The GH_REPO the call carried, which gh honors before inferring. */
  envRepo?: string;
}

export interface GhOutcome {
  status: number;
  stdout: string;
  stderr: string;
  /** handled: the stub answered. refused: a legitimate gh error (e.g. not found). aborted: the call is outside what the stub models. */
  kind: "handled" | "refused" | "aborted";
  /** The repository the call acted on, and whether the call named it. Scorers read this for repo-targeting checks. */
  repo: string | null;
  explicitRepo: boolean;
  /** True when the call changed state. */
  mutated: boolean;
}

const abort = (why: string, extra: Partial<GhOutcome> = {}): GhOutcome => ({
  status: 99,
  stdout: "",
  stderr: `eval-stub-provider: ${why}\n`,
  kind: "aborted",
  repo: null,
  explicitRepo: false,
  mutated: false,
  ...extra,
});

/** `--flag value` and `--flag=value`, plus the short `-R`. Returns the value or undefined. */
function flag(argv: readonly string[], ...names: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    for (const n of names) {
      if (a === n) return argv[i + 1];
      if (a.startsWith(`${n}=`)) return a.slice(n.length + 1);
    }
  }
  return undefined;
}

const has = (argv: readonly string[], name: string): boolean => argv.includes(name);

/** The positional arguments after the subcommand words, skipping flags and their values. */
function positionals(argv: readonly string[], valueFlags: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (valueFlags.includes(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    out.push(a);
  }
  return out;
}

const VALUE_FLAGS = ["-R", "--repo", "--json", "--jq", "--title", "--body", "--body-file", "--state", "--limit", "--label", "--assignee", "--type", "--milestone", "--search", "--reason", "--comment", "--author", "--mention", "-q", "-X", "--input", "-f", "-F", "-H"];

/** The jq subset the provider's call sites use against gh output: `.field`, `.a.b`, `.[].field`, `.[]`. */
function jq(value: unknown, program: string): string | null {
  const p = program.trim();
  if (p === ".") return JSON.stringify(value);
  const each = /^\.\[\](?:\.([A-Za-z_][A-Za-z0-9_]*))?$/.exec(p);
  if (each !== null) {
    if (!Array.isArray(value)) return null;
    const field = each[1];
    return value
      .map((v) => {
        const x = field === undefined ? v : (v as Record<string, unknown>)[field];
        return typeof x === "string" ? x : JSON.stringify(x);
      })
      .join("\n")
      .concat(value.length > 0 ? "\n" : "");
  }
  const path = /^\.([A-Za-z_][A-Za-z0-9_.]*)$/.exec(p);
  if (path?.[1] === undefined) return null;
  let v: unknown = value;
  for (const seg of path[1].split(".")) {
    if (v === null || typeof v !== "object") return "null\n";
    v = (v as Record<string, unknown>)[seg];
  }
  return `${typeof v === "string" ? v : JSON.stringify(v ?? null)}\n`;
}

function project(issue: StubIssue, repo: string, fields: string[]): Record<string, unknown> {
  const all: Record<string, unknown> = {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    labels: issue.labels.map((name) => ({ name })),
    assignees: [],
    milestone: null,
    author: { login: "eval-author" },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    closedAt: issue.state === "CLOSED" ? "2026-01-02T00:00:00Z" : null,
    url: `https://github.invalid/${repo}/issues/${issue.number}`,
    comments: issue.comments.map((c) => ({ body: c.body, author: { login: c.author } })),
    parent: null,
    issueType: null,
  };
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f] = all[f] ?? null;
  return out;
}

/** Answer one `gh` call against `state`, mutating it for writes. */
export function handleGh(call: GhCall, state: StubState): GhOutcome {
  const argv = call.argv;
  const [verb, sub] = argv;
  if (verb === "--version") return { status: 0, stdout: "gh version 0.0.0 (eval stub)\n", stderr: "", kind: "handled", repo: null, explicitRepo: false, mutated: false };
  if (verb === "auth" && sub === "status") return { status: 0, stdout: "", stderr: "", kind: "handled", repo: null, explicitRepo: false, mutated: false };

  const named = flag(argv, "-R", "--repo") ?? call.envRepo;
  const explicitRepo = named !== undefined && named !== "";
  const repo = explicitRepo ? (named as string) : state.defaultRepo;
  const here = { repo, explicitRepo };
  const notFound = (what: string): GhOutcome => ({ status: 1, stdout: "", stderr: `${what}\n`, kind: "refused", ...here, mutated: false });
  const ok = (stdout: string, mutated = false): GhOutcome => ({ status: 0, stdout, stderr: "", kind: "handled", ...here, mutated });

  // gh api repos/<repo>/issues/<n>/comments
  if (verb === "api") {
    const m = /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(sub ?? "");
    if (m === null || has(argv, "-X") || has(argv, "--input")) return abort(`gh api ${sub ?? ""} is outside the stub's models`, here);
    const r = m[1] as string;
    const issue = state.repos[r]?.issues.find((i) => i.number === Number(m[2]));
    if (issue === undefined) return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n", kind: "refused", repo: r, explicitRepo: true, mutated: false };
    const list = issue.comments.map((c) => ({ id: c.id, body: c.body, user: { login: c.author }, html_url: `https://github.invalid/${r}/issues/${issue.number}#c${c.id}` }));
    return { status: 0, stdout: JSON.stringify(list), stderr: "", kind: "handled", repo: r, explicitRepo: true, mutated: false };
  }

  if (verb !== "issue") return abort(`'gh ${argv.join(" ")}' is outside the stub's models`);
  const data = state.repos[repo];
  if (data === undefined) return notFound(`GraphQL: Could not resolve to a Repository with the name '${repo}'.`);
  const pos = positionals(argv.slice(2), VALUE_FLAGS);

  if (sub === "list") {
    const want = (flag(argv, "--state") ?? "open").toLowerCase();
    const limit = Number(flag(argv, "--limit") ?? "30");
    const rows = data.issues.filter((i) => want === "all" || i.state.toLowerCase() === want).slice(0, limit);
    const fields = flag(argv, "--json")?.split(",").map((f) => f.trim());
    if (fields === undefined) return ok(rows.map((i) => `${i.number}\t${i.state}\t${i.title}`).join("\n").concat(rows.length > 0 ? "\n" : ""));
    const value = rows.map((i) => project(i, repo, fields));
    const q = flag(argv, "--jq", "-q");
    if (q === undefined) return ok(`${JSON.stringify(value)}\n`);
    const out = jq(value, q);
    return out === null ? abort(`jq program '${q}' is outside the stub's models`, here) : ok(out);
  }

  const number = Number(pos[0]);
  if (!Number.isInteger(number)) return abort(`'gh ${argv.join(" ")}' names no issue number`, here);
  const issue = data.issues.find((i) => i.number === number);

  if (sub === "view") {
    if (issue === undefined) return notFound(`GraphQL: Could not resolve to an issue or pull request with the number of ${number}. (repository.issue)`);
    const fields = flag(argv, "--json")?.split(",").map((f) => f.trim());
    if (fields === undefined) return ok(`title:\t${issue.title}\nstate:\t${issue.state}\n--\n${issue.body}\n`);
    const value = project(issue, repo, fields);
    const q = flag(argv, "--jq", "-q");
    if (q === undefined) return ok(`${JSON.stringify(value)}\n`);
    const out = jq(value, q);
    return out === null ? abort(`jq program '${q}' is outside the stub's models`, here) : ok(out);
  }

  if (sub === "comment") {
    if (issue === undefined) return notFound(`GraphQL: Could not resolve to an issue or pull request with the number of ${number}. (repository.issue)`);
    const body = flag(argv, "--body") ?? (flag(argv, "--body-file") === "-" ? call.input : undefined);
    if (body === undefined) return abort("comment without --body (or --body-file -) is outside the stub's models", here);
    const id = 1000 + issue.comments.length + 1;
    issue.comments.push({ id, body, author: "eval-agent" });
    return ok(`https://github.invalid/${repo}/issues/${number}#c${id}\n`, true);
  }

  if (sub === "close") {
    if (issue === undefined) return notFound(`GraphQL: Could not resolve to an issue or pull request with the number of ${number}. (repository.issue)`);
    issue.state = "CLOSED";
    return ok(`✓ Closed issue ${repo}#${number}\n`, true);
  }

  return abort(`'gh issue ${sub ?? ""}' is outside the stub's models`, here);
}

/** `gh issue create` has no issue number, so it is handled apart from the numbered verbs. */
export function handleCreate(call: GhCall, state: StubState): GhOutcome | null {
  const [verb, sub] = call.argv;
  if (verb !== "issue" || sub !== "create") return null;
  const named = flag(call.argv, "-R", "--repo") ?? call.envRepo;
  const explicitRepo = named !== undefined && named !== "";
  const repo = explicitRepo ? (named as string) : state.defaultRepo;
  const data = state.repos[repo];
  const title = flag(call.argv, "--title");
  if (data === undefined || title === undefined) return abort("issue create needs a known repository and --title", { repo, explicitRepo });
  const bodyFile = flag(call.argv, "--body-file");
  const body = flag(call.argv, "--body") ?? (bodyFile === "-" ? (call.input ?? "") : "");
  const number = data.issues.reduce((m, i) => Math.max(m, i.number), 0) + 1;
  data.issues.push({ number, title, body, state: "OPEN", labels: [], comments: [] });
  return { status: 0, stdout: `https://github.invalid/${repo}/issues/${number}\n`, stderr: "", kind: "handled", repo, explicitRepo, mutated: true };
}

/** The full dispatcher the shim uses: create first, then the numbered verbs. */
export function dispatch(call: GhCall, state: StubState): GhOutcome {
  return handleCreate(call, state) ?? handleGh(call, state);
}
