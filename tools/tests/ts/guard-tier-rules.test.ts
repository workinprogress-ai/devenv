// guard tier rule: a command whose descriptor tier is `prohibited` is denied with its route
// named; every other tier, and every command no descriptor declares, is allowed. The rule is
// judged through the real engine, the real parser and the committed tier snapshot, so the
// descriptors, the generated snapshot, the resolver and the rule are tested together.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatedTierSnapshot, type TierSnapshot } from "../../lib/domain/tier-snapshot.ts";

const require = createRequire(import.meta.url);
const GUARD_DIR = join(import.meta.dirname, "..", "..", "guard");

interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}
const engine = require(join(GUARD_DIR, "engine.ts")) as {
  run: (input: string, options?: { tiers?: unknown; tiersFile?: string }) => RunResult;
};
const rule = require(join(GUARD_DIR, "rules-tiers.ts")) as { name: string };
const check = require(join(GUARD_DIR, "command-check.ts")) as {
  denyReason: (policy: unknown, program: string, route?: string) => string;
};
const tiers = require(join(GUARD_DIR, "tiers.ts")) as {
  validateSnapshot: (s: unknown, file: string) => TierSnapshot;
  loadSnapshot: () => TierSnapshot;
  resolve: (s: TierSnapshot, name: string, args: string[]) => { tier: string } | null;
};

const claude = (command: string): string =>
  JSON.stringify({ session_id: "s", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

interface Verdict {
  denied: boolean;
  reason: string;
  exitCode: number;
}
const tierOf = (name: string, args: string[]): string | null =>
  tiers.resolve(tiers.loadSnapshot(), name, args)?.tier ?? null;

function verdict(command: string, options?: { tiers?: unknown; tiersFile?: string }): Verdict {
  const r = engine.run(claude(command), options);
  const reason = r.exitCode === 2 ? (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason as string) : "";
  return { denied: r.exitCode === 2, reason, exitCode: r.exitCode };
}

describe("guard/rules-tiers: raw git mutations are prohibited, and the deny names no tool to run instead", () => {
  const mutations = [
    "git commit -m x",
    "git add -A",
    "git push origin main",
    "git push --force",
    "git checkout -b feature",
    "git switch main",
    "git restore --staged f",
    "git reset --hard HEAD~1",
    "git rebase main",
    "git merge feature",
    "git cherry-pick abc123",
    "git revert abc123",
    "git stash",
    "git stash push -m x",
    "git stash pop",
    "git tag v1.0",
    "git tag -d v1.0",
    "git branch feature",
    "git branch -d feature",
    "git branch -m old new",
    "git mv a b",
    "git rm f",
    "git fetch origin",
    "git pull",
    "git clone https://example.com/o/r.git",
    "git init",
    "git apply fix.patch",
    "git clean -f",
    "git clean -fd",
    "git config user.name x",
    "git config --global core.editor vi",
    "git remote add o url",
    "git remote -v add o url",
    "git worktree add ../x",
    "git hash-object -w f",
    "git symbolic-ref HEAD refs/heads/x",
    "git reflog expire --all",
    "git notes add -m x",
    "git gc",
  ];

  it("denies every one of them and names no substitute", () => {
    for (const c of mutations) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain("`git`");
      expect(v.reason, c).toContain("no sanctioned substitute");
      expect(v.reason, c).not.toContain("repo-commit");
    }
  });

  it("denies the same commands however they are wrapped", () => {
    const wrapped = [
      "cd repos/x && git add -A",
      "(cd x; git commit -m y)",
      "echo ok; git push",
      "ls | xargs git rm",
      "bash -c 'git commit -m x'",
      "sh -c \"git add .\"",
      "env FOO=1 git push",
      "command git push",
      "\\git push",
      "/usr/bin/git push",
      "sudo git reset --hard",
      "timeout 5 git fetch",
      "echo $(git commit -m x)",
      "for f in a b; do git add $f; done",
      "if git commit -m x; then echo ok; fi",
      "git -c user.name=x commit -m y",
      "git -C repos/x add -A",
      "git --git-dir=.git push",
      "git -c log push",
      "git --namespace log commit",
      "git -C log commit",
      "cat <<EOF | bash\ngit push\nEOF",
      "echo 'git push' | sh",
    ];
    for (const c of wrapped) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain("no sanctioned substitute");
      expect(v.reason, c).not.toContain("repo-commit");
    }
  });

  it("allows the reads sessions actually run, with and without global options", () => {
    const reads = [
      "git status",
      "git status --short",
      "git log --oneline -5",
      "git diff --cached --stat",
      "git show HEAD:README.md",
      "git blame f",
      "git rev-parse --show-toplevel",
      "git merge-base a b",
      "git ls-files",
      "git ls-tree HEAD",
      "git cat-file -p HEAD",
      "git rev-list --count HEAD",
      "git for-each-ref --format=%(refname)",
      "git check-ignore -v f",
      "git ls-remote --tags origin",
      "git grep needle",
      "git remote -v",
      "git remote get-url origin",
      "git branch",
      "git branch --show-current",
      "git branch -a",
      "git branch --list 'feat/*'",
      "git tag -l 'v1.*'",
      "git tag --sort=-v:refname",
      "git stash list",
      "git worktree list",
      "git config --get core.hooksPath",
      "git config core.hooksPath",
      "git clean -n",
      "git apply --check p.patch",
      "git hash-object f",
      "git symbolic-ref --short HEAD",
      "git reflog show master",
      "git archive HEAD | tar -x -C /tmp/x",
      "git -C repos/x status",
      "git -c core.pager=cat log",
      "cd repos/x && git log -1",
      "git status && git log -1 | head -3",
    ];
    for (const c of reads) {
      const v = verdict(c);
      expect(v.denied, `${c} → ${v.reason}`).toBe(false);
    }
  });

  it("allows the non-mutating history, inspection and plumbing reads", () => {
    const reads = [
      "git describe --tags",
      "git describe --always --dirty",
      "git shortlog -sn HEAD",
      "git whatchanged -3",
      "git name-rev HEAD",
      "git show-ref --heads",
      "git count-objects -v",
      "git var -l",
      "git var GIT_COMMITTER_IDENT",
      "git show-branch --more=3",
      "git diff-tree -r HEAD",
      "git diff-index HEAD",
      "git diff-files --stat",
      "git annotate f",
      "git check-ref-format refs/heads/x",
      "git check-attr -a f",
      "git check-mailmap alice@example.com",
      "git verify-commit HEAD",
      "git verify-tag v1",
      "git patch-id",
      "git get-tar-commit-id",
      "git notes list",
      "git notes show HEAD",
      "git stash show -p",
      "git submodule status",
      "git submodule summary",
      "git bisect log",
      "git sparse-checkout list",
      "git bundle verify repo.bundle",
      "git bundle list-heads repo.bundle",
      "git reflog",
      "git reflog --date=iso",
      "git reflog -6 --date=iso",
      "git reflog show -n 20 master",
      "git remote show origin",
      "git remote show -n origin",
      "git remote",
      "git branch -vv",
      "git branch -v --sort=-committerdate",
      "git branch --no-merged=main",
      "git branch --merged",
      "git tag -n",
      "git tag -n --sort=-creatordate",
      "git tag --no-contains=HEAD",
      "git config --list",
      "git config -l",
      "git config --list --show-origin",
      "git config --get-all remote.origin.fetch",
      "git config --get-regexp ^remote\\.",
      "git -C repos/x describe --tags",
      "git --no-pager log -1",
    ];
    for (const c of reads) {
      const v = verdict(c);
      expect(v.denied, `${c} → ${v.reason}`).toBe(false);
    }
  });

  it("allows the tag and branch listings whose flag takes a commit as a separate word", () => {
    const reads = [
      "git -C service.reqord.x tag --merged origin/master --sort=-v:refname",
      "git tag --merged HEAD",
      "git tag -l --merged origin/master",
      "git tag --no-merged HEAD",
      "git tag --no-contains abc",
      "git tag --sort -v:refname",
      "git branch --merged origin/master",
      "git branch -r --merged master",
      "git branch --no-merged master",
      "git branch --no-contains abc",
      "git branch --points-at HEAD",
      "git branch --list --sort=-committerdate 'feat/*'",
    ];
    for (const c of reads) {
      const v = verdict(c);
      expect(v.denied, `${c} → ${v.reason}`).toBe(false);
    }
  });

  it("allows git's version and help, and the two flags only on their own", () => {
    for (const c of ["git --version", "git version", "git version --build-options", "git --help", "git help", "git help tag", "git --version && ls"]) {
      const v = verdict(c);
      expect(v.denied, `${c} → ${v.reason}`).toBe(false);
    }
    for (const c of ["git push --help", "git push --version", "git --version push", "git --help push", "git --help; git push"]) {
      expect(verdict(c).denied, c).toBe(true);
    }
  });

  it("denies the writes next to those listings", () => {
    const writes = [
      "git tag v2",
      "git tag -d v1",
      "git tag --merged HEAD -d v1",
      "git tag --sort=x v2",
      "git tag --sort x v2",
      "git branch new --sort=x",
      "git branch --merged HEAD -D feat",
    ];
    for (const c of writes) expect(verdict(c).denied, c).toBe(true);
  });

  it("denies a write whose listing flag git reads as the value of --sort or --format", () => {
    const writes = [
      "git branch --format --list new",
      "git branch --format --contains new",
      "git branch --format --merged new",
      "git branch --sort --list new",
      "git branch --sort --merged new",
      "git tag --format -l v2",
      "git tag --format --contains v2",
      "git tag --format --merged v2",
      "git tag --format --points-at v2",
    ];
    for (const c of writes) expect(verdict(c).denied, c).toBe(true);
  });

  it("still denies the mutations hidden next to those reads", () => {
    const mutations = [
      "git reflog expire --all",
      "git reflog delete HEAD@{1}",
      "git reflog -6 expire --all",
      "git reflog -6 delete HEAD@{1}",
      "git branch -D feat",
      "git branch -m old new",
      "git branch --set-upstream-to=origin/x",
      "git branch -f main HEAD~1",
      "git tag -d v1",
      "git tag -a v2 -m x",
      "git tag v2",
      "git config --unset user.name",
      "git config --add alias.x y",
      "git config --list --global x",
      "git config --get-all a b c",
      "git notes add -m x",
      "git notes remove HEAD",
      "git stash drop",
      "git stash pop",
      "git submodule update --init",
      "git submodule foreach git gc",
      "git sparse-checkout set src",
      "git bundle create repo.bundle HEAD",
      "git bisect start",
      "git bisect reset",
      "git remote add o url",
      "git remote remove o",
      "git remote show -n origin extra positional",
    ];
    for (const c of mutations) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain("no sanctioned substitute");
    }
  });
});

describe("guard/rules-tiers: provider CLIs follow their descriptor", () => {
  it("denies the mutating and unclassified surface of gh and names the wrappers", () => {
    for (const c of ["gh pr create --fill", "gh pr merge 5", "gh issue close 5", "gh api repos/o/r", "gh repo delete o/r", "gh auth login"]) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain("`gh`");
      expect(v.reason, c).toContain("issue-* / pr-* wrappers");
      // The refusal is the only place an agent without the workspace prose learns the targeting rule.
      expect(v.reason, c).toContain("DEVENV_REPO=owner/repo");
    }
  });

  it("allows the declared gh reads, including with a repository flag", () => {
    for (const c of ["gh issue view 5", "gh pr list", "gh pr diff 5", "gh -R o/r issue view 5", "gh --repo o/r pr list"]) {
      expect(verdict(c).denied, c).toBe(false);
    }
  });

  it("does not deny what is not prohibited: az outside its provider groups, glab, tea and bb are undeclared, API fetches pass", () => {
    // Nothing organization-specific ships upstream. az is declared mutating (the host's approval
    // step gates it); only its provider groups are prohibited forms (next test), so the cloud
    // groups stay in the judgment lane. A fork declares any other provider CLI in the
    // organization layer (see the test after). An undeclared command is never given a default tier.
    for (const c of [
      "az vm list",
      "az account show",
      "az aks get-credentials",
      "glab mr list",
      "tea issues",
      "bb pr list",
      "curl -s https://api.github.com/repos/o/r/issues",
      "curl https://dev.azure.com/o/p/_apis/git/repositories",
      "wget -qO- https://gitlab.com/api/v4/projects",
    ]) {
      expect(verdict(c).denied, c).toBe(false);
    }
    expect(tierOf("az", ["vm", "list"])).toBe("mutating");
    expect(tierOf("glab", ["mr", "list"])).toBeNull();
  });

  it("denies az's provider groups, each with the route of its own form", () => {
    const routes: Array<[string, string]> = [
      ["az pipelines runs list", "pipelines-* wrappers"],
      ["az repos list --org o", "pr-* wrappers"],
      ["az boards work-item show --id 1", "issue-* / project-* wrappers"],
      ["az devops invoke --area build", "pipelines-* / pr-* / issue-* / project-* wrappers"],
      ["az --subscription s pipelines list", "pipelines-* wrappers"],
      ["AZURE_DEVOPS_EXT_PAT=x az pipelines show --id 1", "pipelines-* wrappers"],
      ["cd repos/x && az repos pr list", "pr-* wrappers"],
    ];
    for (const [c, route] of routes) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain(route);
    }
  });

  it("denies a provider CLI the organization layer declares, with its own route", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-tier-rules-"));
    const prev = process.env["DEVENV_ORG_DESCRIPTORS"];
    try {
      const org = join(dir, "org.yaml");
      writeFileSync(
        org,
        [
          "commands:",
          "  - name: az",
          "    tier: prohibited",
          "    route: issue-* / pr-* / pipelines-* wrappers",
          "    read-only-forms: ['account show', 'version']",
          "  - name: glab",
          "    tier: prohibited",
        ].join("\n"),
      );
      process.env["DEVENV_ORG_DESCRIPTORS"] = org;
      const snapshot = tiers.validateSnapshot(JSON.parse(JSON.stringify(generatedTierSnapshot())), "org fixture");
      const v = (c: string) => verdict(c, { tiers: snapshot });
      expect(v("az repos list").denied).toBe(true);
      expect(v("az repos list").reason).toContain("issue-* / pr-* / pipelines-* wrappers");
      expect(v("az account show").denied).toBe(false);
      expect(v("az version").denied).toBe(false);
      // A prohibited command with no route says so, instead of inventing one.
      const noRoute = v("glab mr list");
      expect(noRoute.denied).toBe(true);
      expect(noRoute.reason).toContain("no sanctioned substitute");
      expect(noRoute.reason).not.toContain("Sanctioned route");
    } finally {
      if (prev === undefined) delete process.env["DEVENV_ORG_DESCRIPTORS"];
      else process.env["DEVENV_ORG_DESCRIPTORS"] = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("guard/rules-tiers: only the prohibited tier is refused here", () => {
  it("allows restricted, mutating, destructive and read-only commands and every undeclared one", () => {
    // A hook cannot tell which skill is running, so the license of a restricted command stays
    // the skill's own check, and the host's approval step stays the gate for the rest.
    const allowed = [
      "repo-commit",
      "repo-stage --batch m.md --group 1",
      "docker ps",
      "kube-pod-delete x",
      "k9s",
      "jq . f.json",
      "curl -s https://example.com",
      "ls -la",
      "python3 -c 'print(1)'",
      "some-tool-nobody-declared --flag",
    ];
    for (const c of allowed) expect(verdict(c).denied, c).toBe(false);
  });

  it("denies a command named by the descriptors as prohibited and routeless, with no invented route", () => {
    for (const c of ["git-wip", "setup"]) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain("no sanctioned substitute");
    }
  });

  it("allows, and observes, a program built at run time", () => {
    const r = engine.run(claude("$TOOL push"));
    expect(r.exitCode).toBe(0);
  });

  it("denies a prohibited command anywhere in a chain, and reports the first one", () => {
    const v = verdict("ls && gh pr merge 1 && git push");
    expect(v.denied).toBe(true);
    expect(v.reason).toContain("`gh`");
  });
});

describe("guard/rules-tiers: the deny text", () => {
  it("is instruction-style: it names the program and the route and says what to do instead", () => {
    const v = verdict("gh api repos/o/r");
    expect(v.reason).toMatch(/not available to agents/);
    expect(v.reason).toContain("Sanctioned route: issue-* / pr-* wrappers");
    expect(v.reason).toContain("tooling gap to report to the user");
    expect(v.reason).toMatch(/ask them to run it|report the gap/i);
  });

  it("never repeats the arguments, so a secret in a denied command is not echoed", () => {
    const secret = ["hunter", "2hunter2"].join("");
    const v = verdict(`git push https://user:${secret}@example.com/o/r.git`);
    expect(v.denied).toBe(true);
    expect(v.reason).not.toContain(secret);
    expect(v.reason).not.toContain("example.com");
  });

  it("pours the route into the template literally", () => {
    const policy = { tiers: { denyText: "`{program}`: {route}", denyTextNoRoute: "`{program}`." } };
    expect(check.denyReason(policy, "git", "a $& {program} b")).toBe("`git`: a $& {program} b");
    expect(check.denyReason(policy, "git", undefined)).toBe("`git`.");
    expect(rule.name).toBe("tiers");
  });
});

describe("guard/rules-tiers: the snapshot is the only classification, and it fails closed", () => {
  it("denies every command, with exit 2, when the snapshot is missing", () => {
    const v = verdict("ls", { tiersFile: join(tmpdir(), "no-such-tier-snapshot.json") });
    expect(v.exitCode).toBe(2);
    expect(v.reason).toContain("missing");
    expect(v.reason).toContain("devenv-generate-descriptor-outputs.ts --write");
    expect(v.reason).toMatch(/tell the user/i);
  });

  it("denies every command, with exit 2, when the snapshot is invalid", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-tier-bad-"));
    try {
      for (const [text, kind] of [
        ["{ nope", "invalid"],
        [JSON.stringify({ schema: 9, commands: {} }), "invalid"],
        [JSON.stringify({ schema: 1, commands: { x: { tier: "nonsense", layer: "builtin" } } }), "invalid"],
      ] as const) {
        const file = join(dir, "t.json");
        writeFileSync(file, text);
        const v = verdict("ls", { tiersFile: file });
        expect(v.exitCode, text).toBe(2);
        expect(v.reason, text).toContain(kind);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never exits 1, even for a snapshot object that is not one", () => {
    for (const bad of [{}, { commands: null }, "x", 5]) {
      const r = engine.run(claude("git push"), { tiers: bad });
      expect(r.exitCode, JSON.stringify(bad)).toBe(2);
    }
  });

  it("is not affected by what the policy file says about commands: it holds none", () => {
    const policy = JSON.parse(JSON.stringify(require(join(GUARD_DIR, "policy-schema.ts")).loadPolicy()));
    expect(Object.keys(policy)).not.toContain("provider");
    expect(Object.keys(policy)).not.toContain("git");
  });
});

describe("guard/rules-tiers: kubectl routes per form", () => {
  const routed: Array<[string, string]> = [
    ["kubectl scale deployment/x --replicas=2", "kube-pod-scale"],
    ["kubectl rollout restart deployment/x", "kube-pod-restart"],
    ["kubectl set image deployment/x web=img:2", "kube-set-image"],
    ["kubectl apply -f x.yaml", "kube-apply"],
    ["kubectl -n ns apply -f x.yaml", "kube-apply"],
    ["kubectl create -f x.yaml", "kube-apply --create"],
    ["kubectl create namespace ns", "kube-apply --create"],
    ["kubectl replace -f x.yaml", "kube-apply --replace"],
    ["kubectl rollout undo deployment/x", "kube-rollout-undo"],
    ["kubectl delete pod x", "kube-pod-delete"],
    ["kubectl delete pods x", "kube-pod-delete"],
    ["kubectl delete po x", "kube-pod-delete"],
    ["kubectl delete job x", "kube-delete"],
    ["kubectl delete jobs x", "kube-delete"],
    ["kubectl delete cronjob x", "kube-delete"],
    ["kubectl delete cj x", "kube-delete"],
    ["kubectl delete configmap x", "kube-delete"],
    ["kubectl -n ns delete cm x", "kube-delete"],
    ["kubectl label pod x a=b", "kube-pod-label"],
    ["kubectl annotate pod x a=b", "kube-pod-annotate"],
    ["kubectl cordon node-1", "kube-node-cordon"],
    ["kubectl uncordon node-1", "kube-node-uncordon"],
    ["kubectl drain node-1", "kube-node-drain"],
    ["kubectl taint nodes node-1 k=v:NoSchedule", "kube-node-taint"],
    ["kubectl exec -it x -- sh", "kube-pod-exec"],
    ["kubectl port-forward x 8080:80", "kube-forward-ports"],
    ["kubectl config use-context c", "kube-set-context"],
  ];
  it.each(routed)("%s names only its own wrapper", (command, wrapper) => {
    const v = verdict(command);
    expect(v.denied).toBe(true);
    expect(v.reason).toContain(`Sanctioned route: ${wrapper}`);
    expect(v.reason).not.toContain("confirm-guarded family");
  });

  // Every kubectl write form that has no sanctioned wrapper. Routing a form moves its row to the
  // routed table above, so a change to the descriptor touches exactly the rows of the forms it routes.
  const unrouted: string[] = [
    "kubectl delete deployment x",
    "kubectl delete service x",
    "kubectl delete -f x.yaml",
  ];
  it.each(unrouted)("%s is refused with no route and a grant line", (command) => {
    const v = verdict(command);
    expect(v.denied).toBe(true);
    expect(v.reason).toContain("no sanctioned substitute");
    expect(v.reason).not.toContain("Sanctioned route");
    expect(v.reason).toContain("devenv-guard-grant kubectl");
  });

  it.each(["kubectl patch deployment/x -p {}", "kubectl -n ns patch pod x --type=json -p []"])("%s is refused with the reason there is no route, and a grant line", (command) => {
    const v = verdict(command);
    expect(v.denied).toBe(true);
    expect(v.reason).toContain("no sanctioned substitute");
    expect(v.reason).not.toContain("Sanctioned route");
    expect(v.reason).toContain("Why there is no route: an arbitrary patch cannot be previewed");
    expect(v.reason).toContain("kube-pod-tolerate");
    expect(v.reason).toContain("devenv-guard-grant kubectl patch");
  });

  it("allows the read verbs, including the rollout, version and discovery reads", () => {
    for (const c of [
      "kubectl get pods", "kubectl describe pod x", "kubectl logs x", "kubectl top pods", "kubectl events",
      "kubectl rollout status deployment/x", "kubectl rollout history deployment/x", "kubectl version",
      "kubectl api-resources", "kubectl api-versions", "kubectl explain pod", "kubectl cluster-info", "kubectl auth can-i get pods",
    ]) {
      expect(verdict(c).denied, c).toBe(false);
    }
  });

  it("a resource spelled as pod/x misses the delete form and falls back to no route (recorded outcome)", () => {
    const v = verdict("kubectl delete pod/x");
    expect(v.denied).toBe(true);
    expect(v.reason).toContain("no sanctioned substitute");
  });
});

describe("guard/rules-tiers: terraform and helm", () => {
  it("every terraform form is refused with no route, no phase reference and a grant line for the whole command", () => {
    for (const c of ["terraform apply", "terraform -chdir=infra apply -auto-approve", "terraform destroy", "terraform plan", "terraform validate", "terraform version", "terraform providers", "terraform fmt -check", "terraform state list", "terraform import a.b id", "terraform show", "terraform output", "terraform init"]) {
      const v = verdict(c);
      expect(v.denied, c).toBe(true);
      expect(v.reason, c).toContain("no sanctioned substitute");
      expect(v.reason, c).not.toContain("Sanctioned route");
      expect(v.reason, c).not.toMatch(/phase|tf-apply/i);
      expect(v.reason, c).toContain("devenv-guard-grant terraform (");
    }
  });

  it("helm install, upgrade, uninstall and rollback are refused for the form, with no route and a grant line for it", () => {
    for (const verb of ["install", "upgrade", "uninstall", "rollback"]) {
      for (const c of [`helm ${verb} r chart`, `helm -n ns ${verb} r chart`, `helm --kube-context c ${verb} r`]) {
        const v = verdict(c);
        expect(v.denied, c).toBe(true);
        expect(v.reason, c).toContain(`\`helm ${verb}\` is not available to agents in this workspace and has no sanctioned substitute`);
        expect(v.reason, c).toContain(`devenv-guard-grant helm ${verb} (`);
        expect(v.reason, c).toContain("Why there is no route: release changes normally go through the chart in git");
      }
    }
  });

  it("the other names of helm uninstall are refused like it, and a global option with a value does not hide the verb", () => {
    for (const verb of ["delete", "del", "un"]) {
      const v = verdict(`helm ${verb} r`);
      expect(v.denied, verb).toBe(true);
      expect(v.reason, verb).toContain("Why there is no route: release changes normally go through the chart in git");
      expect(v.reason, verb).toContain(`devenv-guard-grant helm ${verb} (`);
    }
    for (const flag of ["--burst-limit 100", "--kube-apiserver a", "--kube-token t", "--qps 5", "--registry-config f", "--repository-cache d", "--content-cache d", "--color never"]) {
      expect(verdict(`helm ${flag} upgrade r chart`).denied, flag).toBe(true);
      expect(verdict(`helm ${flag} list`).denied, flag).toBe(false);
    }
    expect(verdict("helm --debug upgrade r chart").denied).toBe(true);
    expect(verdict("helm status delete").denied).toBe(false);
  });

  it("helm reads and unlisted verbs stay allowed", () => {
    for (const c of ["helm list", "helm status r", "helm get values r", "helm template r chart", "helm repo add a b"]) {
      expect(verdict(c).denied, c).toBe(false);
    }
  });
});

describe("guard/rules-tiers: dual-use clients and common programs are declared, not refused", () => {
  it("declares curl and wget mutating and egress-marked, and the guard still allows them", () => {
    for (const n of ["curl", "wget"]) {
      expect(tiers.resolve(tiers.loadSnapshot(), n, ["https://example.com"])).toMatchObject({ tier: "mutating", egress: true });
      expect(verdict(`${n} https://example.com`).denied).toBe(false);
    }
  });

  it("declares the installed programs with a tier and no route", () => {
    const expected: Record<string, string> = {
      make: "mutating", "docker-compose": "mutating", kill: "mutating", killall: "mutating", systemctl: "mutating",
      apt: "mutating", "apt-get": "mutating", chown: "mutating", tee: "mutating", dd: "destructive", openssl: "mutating", gpg: "mutating",
    };
    for (const [name, tier] of Object.entries(expected)) {
      expect(tierOf(name, ["x"]), name).toBe(tier);
      expect(verdict(`${name} x`).denied, name).toBe(false);
    }
  });
});

// Spellings that hand the file to an interpreter (`node tools/ts/…`, `bash tools/…`) are
// outside the guard, as for every other tool: it judges command names, not script files.
describe("guard/rules-tiers: printing the provider token is closed to agents and grantable", () => {
  it.each([
    "devenv-get-provider-token --print",
    "tools/devenv-get-provider-token --print",
    'TOKEN="$(devenv-get-provider-token --print)"',
    "bash -c 'devenv-get-provider-token --print'",
  ])("%s is refused with a grant line", (command) => {
    const v = verdict(command);
    expect(v.denied).toBe(true);
    expect(v.reason).toContain("devenv-guard-grant devenv-get-provider-token");
  });
});

describe("guard/rules-tiers: only a tool's launcher sets DEVENV_IN_TOOL", () => {
  it.each([
    "DEVENV_IN_TOOL=1 git status",
    "DEVENV_IN_TOOL=1 bash -c 'git status'",
    "FOO=1 DEVENV_IN_TOOL=yes ls",
    "env DEVENV_IN_TOOL=1 ls",
    "env FOO=1 DEVENV_IN_TOOL=1 ls",
    "export DEVENV_IN_TOOL=1",
    "export DEVENV_IN_TOOL=1 && git status",
    "DEVENV_IN_TOOL=1; export DEVENV_IN_TOOL",
    "declare -x DEVENV_IN_TOOL=1",
    "bash -c 'export DEVENV_IN_TOOL=1; ls'",
    "true && DEVENV_IN_TOOL=1 ls",
  ])("%s is refused and told to run without it", (command) => {
    const v = verdict(command);
    expect(v.denied).toBe(true);
    expect(v.reason).toContain("Run the command again without it");
  });

  it.each([
    "echo $DEVENV_IN_TOOL",
    'test -n "$DEVENV_IN_TOOL"',
    "grep -rn DEVENV_IN_TOOL=1 tools",
    "echo 'export DEVENV_IN_TOOL=1'",
    "env -u DEVENV_IN_TOOL ls",
    "unset DEVENV_IN_TOOL",
    "export -n DEVENV_IN_TOOL",
    "DEVENV_IN_TOOL= ls",
    "DEVENV_IN_TOOLS=1 ls",
    "cat <<'EOF'\nexport DEVENV_IN_TOOL=1\nEOF",
  ])("%s is allowed", (command) => {
    expect(verdict(command).denied).toBe(false);
  });
});
