// commit-format.ts — the conventional-commit title check shared by the PR
// tools. The type list mirrors the `type-enum` of the repo-root
// commitlint.config.js, the authoritative source every surface derives from.
//
// Strip-only compatible: runs natively under `node <file>.ts`.

/** Allowed conventional-commit types (equal to commitlint.config.js type-enum). */
export const COMMIT_TYPES: readonly string[] = [
  "build", "chore", "ci", "docs", "feat", "fix", "perf", "refactor", "revert", "style", "test",
  "major", "minor", "patch",
];

const CONVENTIONAL_TITLE = new RegExp(`^(${COMMIT_TYPES.join("|")})(\\([^)]+\\))?!?: .+`);

/** True when `title` is `type(scope)!: subject` with an allowed type. */
export function conventionalCommitsOk(title: string): boolean {
  return CONVENTIONAL_TITLE.test(title);
}

/** Most bullets a commit message may have: what does not fit belongs in the PR. */
export const MAX_COMMIT_BULLETS = 5;
/** Longest bullet of a commit message, in characters without its marker. */
export const MAX_BULLET_LENGTH = 100;

/**
 * Why the bullets of a commit message are too many or too long; empty when they are fine.
 * A bullet includes its indented continuation lines. Code blocks do not count, and
 * nothing from a `BREAKING CHANGE:` footer on does.
 */
export function bulletProblems(message: string): string[] {
  const bullets: string[] = [];
  let fenced = false;
  let open = false;
  for (const line of message.split("\n").slice(1)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      open = false;
      continue;
    }
    if (fenced) continue;
    if (/^BREAKING[ -]CHANGE:/.test(line)) break;
    const bullet = /^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet !== null) {
      // The marker of a listed breaking change is still that footer, not a bullet.
      open = !/^BREAKING[ -]CHANGE:/.test(bullet[1] ?? "");
      if (open) bullets.push((bullet[1] ?? "").trim());
    } else if (open && /^\s+\S/.test(line)) {
      bullets[bullets.length - 1] += ` ${line.trim()}`;
    } else open = false;
  }
  const problems: string[] = [];
  if (bullets.length > MAX_COMMIT_BULLETS) problems.push(`it has ${bullets.length} bullets; at most ${MAX_COMMIT_BULLETS} are allowed`);
  for (const b of bullets) {
    if (b.length > MAX_BULLET_LENGTH) problems.push(`a bullet has ${b.length} characters; at most ${MAX_BULLET_LENGTH} are allowed: ${b.slice(0, 60)}…`);
  }
  return problems;
}
