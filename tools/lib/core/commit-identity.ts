// commit-identity.ts — commit and publish only under the user's own identity.
//
// Git prefers a name or address from the repository's own config, or from the
// environment, over the user's without a word. A clone in which a test left
// `user.email = t@t` therefore signs every commit with it, and nobody notices. The
// user's identity is the one in their global git config, with the files it includes.
//
// Strip-only compatible: runs natively under `node <file>.ts`.

import { spawnSync } from "node:child_process";
import { gitCheck } from "./git.ts";
import { isProtectedBranch } from "./protected-branch.ts";

export interface Identity {
  name: string;
  email: string;
}

type Role = "author" | "committer";

export const formatIdentity = (id: Identity): string => `${id.name} <${id.email}>`;
const same = (a: Identity, b: Identity): boolean => a.name === b.name && a.email === b.email;
const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

function configValue(repo: string | null, scope: string, role: Role, field: keyof Identity): string {
  for (const key of [`${role}.${field}`, `user.${field}`]) {
    const value = gitCheck(repo, ["config", scope, "--includes", "--get", key]).out.trim();
    if (value !== "") return value;
  }
  return "";
}

/**
 * A value of the user's global config as it applies here. Asked for without `--global`, because
 * git then also reads ~/.config/git/config and every condition of an includeIf. Of several
 * values the last one counts, as for git itself.
 */
function globalValue(repo: string | null, role: Role, field: keyof Identity): string {
  for (const key of [`${role}.${field}`, `user.${field}`]) {
    const values = gitCheck(repo, ["config", "--show-scope", "--get-all", key]).out.split("\n").filter((l) => l.startsWith("global\t"));
    const value = values.at(-1)?.slice("global\t".length).trim() ?? "";
    if (value !== "") return value;
  }
  return "";
}

/** The identity git would use, as git itself writes it; the error text when it has none. */
function gitIdentity(repo: string | null, role: Role, env: NodeJS.ProcessEnv): Identity | string {
  const args = [...(repo === null ? [] : ["-C", repo]), "var", `GIT_${role.toUpperCase()}_IDENT`];
  const r = spawnSync("git", args, { encoding: "utf8", env });
  const m = /^(.*) <(.*)> \d+ [+-]\d{4}$/.exec((r.stdout ?? "").trim());
  return r.status === 0 && m !== null ? { name: m[1] ?? "", email: m[2] ?? "" } : (r.stderr ?? "").trim();
}

/** The user's own identity from their global git config, or null when it holds none. */
export function userIdentity(repo: string | null, role: Role = "author"): Identity | null {
  const name = globalValue(repo, role, "name");
  const email = globalValue(repo, role, "email");
  if (name === "" || email === "") return null;
  // Through git once, so both sides of a comparison are cleaned up the same way.
  const upper = role.toUpperCase();
  const cleaned = gitIdentity(repo, role, { ...process.env, [`GIT_${upper}_NAME`]: name, [`GIT_${upper}_EMAIL`]: email });
  return typeof cleaned === "string" ? null : cleaned;
}

const NO_USER_IDENTITY = [
  "your global git config holds no name and address, so nothing tells whose commit this would be",
  "set them yourself: git config --global user.name '<name>' and git config --global user.email '<address>'",
];

/** Where the value of one field comes from, and the command with which the user removes it there. */
function fieldSource(repo: string | null, role: Role, field: keyof Identity): string {
  const env = `GIT_${role.toUpperCase()}_${field.toUpperCase()}`;
  if ((process.env[env] ?? "") !== "") return `the ${field} is set by ${env} in the environment; remove it with: unset ${env}`;
  for (const key of [`${role}.${field}`, `user.${field}`]) {
    const r = gitCheck(repo, ["config", "--show-scope", "--show-origin", "--get", key]);
    const [scope = "", origin = ""] = r.out.split("\t");
    if (!r.ok) continue;
    const at = `${origin.replace(/^file:/, "")} (${key})`;
    const flag = scope === "worktree" ? "--worktree" : "--local";
    return scope === "local" || scope === "worktree"
      ? `the ${field} is set in ${at}; remove it with: git config ${flag} --unset-all ${key}`
      : `the ${field} is set in ${origin === "" ? `the ${scope} config` : at}; remove it there`;
  }
  return `the ${field} comes from no git config`;
}

/** Why a commit made now would not carry the user's own identity; empty when it would. */
export function identityProblems(repo: string | null = null): string[] {
  for (const role of ["author", "committer"] as const) {
    const user = userIdentity(repo, role);
    if (user === null) return NO_USER_IDENTITY;
    const used = gitIdentity(repo, role, process.env);
    if (typeof used === "string") return [`git has no usable ${role} identity: ${used}`];
    if (same(used, user)) continue;
    return [
      `git would use ${formatIdentity(used)} as the ${role}, but you are ${formatIdentity(user)}`,
      ...(["name", "email"] as const).filter((f) => used[f] !== user[f]).map((f) => fieldSource(repo, role, f)),
      "for a different identity in some repositories, use includeIf in your global git config",
    ];
  }
  return [];
}

/** Whether nobody can receive mail there: no domain, or one that is reserved for examples and tests. */
export function impossibleAddress(email: string): boolean {
  const domain = /^[^@\s]+@([^@\s]+)$/.exec(email)?.[1]?.toLowerCase();
  if (domain === undefined || !/^[^.]+(\.[^.]+)+$/.test(domain)) return true;
  return /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/.test(domain);
}

/** A test for an identity that is nobody's: impossible, or left in the repo's own config. Never the user's own. */
function wrongIdentityTest(repo: string | null): (id: Identity) => boolean {
  const strays: Identity[] = [];
  const user = userIdentity(repo);
  for (const scope of ["--local", "--worktree"]) {
    for (const role of ["author", "committer"] as const) {
      const name = configValue(repo, scope, role, "name");
      const email = configValue(repo, scope, role, "email");
      if (user === null || (name === "" && email === "")) continue;
      const stray = { name: name || user.name, email: email || user.email };
      if (!same(stray, user)) strays.push(stray);
    }
  }
  return (id) => {
    if (user !== null && same(id, user)) return false;
    return impossibleAddress(id.email) || strays.some((s) => same(s, id) || (s.email === id.email && s.email !== user?.email));
  };
}

/** Whether the author of `ref` is a wrong identity that the user's own should replace. */
export function wrongAuthor(repo: string | null, ref: string): Identity | null {
  const [name = "", email = ""] = gitCheck(repo, ["log", "-1", "--format=%an%n%ae", ref]).out.split("\n");
  return wrongIdentityTest(repo)({ name, email }) ? { name, email } : null;
}

/** The remote branches that count as landed history for a push, as arguments that exclude them. */
export function notOnProtected(repo: string | null, remote: string): string[] {
  const refs = gitCheck(repo, ["for-each-ref", "--format=%(refname)", `refs/remotes/${remote}/`]).out.split("\n");
  const prefix = `refs/remotes/${remote}/`;
  return refs.filter((r) => r !== "" && r !== `${prefix}HEAD` && isProtectedBranch(r.slice(prefix.length))).map((r) => `^${r}`);
}

/**
 * Why the commits of `revisions` (arguments of `git log`) must not be published: some carry a
 * wrong identity. Commits of other people are fine. Empty when all are; ends with the way out.
 */
export function rangeIdentityProblems(repo: string | null, revisions: string[]): string[] {
  const log = gitCheck(repo, ["log", "--topo-order", "--format=%h%x00%P%x00%an%x00%ae%x00%cn%x00%ce%x00%s", ...revisions, "--"]);
  if (!log.ok) return [`cannot read the commits to check their identity: ${log.err.trim()}`];
  const isWrong = wrongIdentityTest(repo);
  const user = userIdentity(repo);
  const wrong: { sha: string; parents: string; line: string }[] = [];
  let othersAfterOldest = false;
  let others = false;
  for (const entry of log.out.split("\n").filter((l) => l !== "")) {
    const [sha = "", parents = "", an = "", ae = "", cn = "", ce = "", subject = ""] = entry.split("\0");
    const author = { name: an, email: ae };
    const committer = { name: cn, email: ce };
    if (isWrong(author) || isWrong(committer)) {
      othersAfterOldest = others;
      const who = isWrong(author) ? `author ${formatIdentity(author)}` : `committer ${formatIdentity(committer)}`;
      wrong.push({ sha, parents, line: `${sha} ${subject} — ${who}` });
    } else if (user === null || !same(author, user)) others = true;
  }
  const oldest = wrong[wrong.length - 1];
  if (oldest === undefined) return [];
  if (user === null) return [...wrong.map((w) => w.line), ...NO_USER_IDENTITY];
  const from = oldest.parents === "" ? "--root" : `${oldest.sha}^`;
  const amend = `git commit --amend --no-edit --author=${shellQuote(formatIdentity(user))}`;
  return [
    `${wrong.length} commit(s) carry an identity that is not a person's:`,
    ...wrong.map((w) => w.line),
    // The rebase would put the user's name on every commit it replays.
    ...(othersAfterOldest
      ? [`the user corrects them with: git rebase -i ${from}, marking exactly these as edit, and for each: ${amend} && git rebase --continue`]
      : [`the user corrects them with: git rebase ${from} --exec ${shellQuote(amend)}`]),
    "commits that are already on the remote then need the user's git push --force-with-lease",
  ];
}
