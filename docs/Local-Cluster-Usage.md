# Local Kubernetes Clusters (k3d)

This note covers the local-cluster workflow inside the dev container: what
devenv provides, what lives in the app/devops repos, and how the pieces fit
together. For remote clusters (staging, prod), the same `kube-*` tools and
`k9s`/`telepresence` work unchanged — only the kubeconfig context differs.

## What ships where

devenv is **org-neutral by design**: it provides the tooling layer only.

| Layer | Lives in | Examples |
|---|---|---|
| Tooling (binaries, wrappers, docs) | devenv | `install-extras kubernetes-tools` (k3d, k9s, telepresence), the `kube-*` wrapper family, this doc |
| Cluster lifecycle and platform | the domain repo (`devops.<domain>.infra`, from `template.devops`), operated by `envctl` (`tool.envctl`) | `envctl create` / `apply` / `destroy`: the k3d cluster with the kubelet gate flag, app namespaces, pull secrets, platform releases, host backing |
| App shape and versions | the app's gitops repo (`gitops.<app>`, from `template.gitops`) | plain manifests and `environment.json`, applied by lander and written by `srs` |

For a new domain, start from `template.devops` — do not add app-specific
cluster bootstrap to devenv.

## Prerequisites (host)

k3s inside k3d node containers hard-requires the **cpuset cgroup controller**.
The container warns loudly at every start when it is missing, and
`install-extras kubernetes-tools` re-checks before installing k3d. The fix is
host-side and one-time per machine:
[Dev-container-environment.md — Host preparation: cpuset delegation](Dev-container-environment.md#host-preparation-cpuset-delegation-for-local-kubernetes).

The one non-default create flag that matters on this stack (`envctl` creates
clusters with k3d 5.9 or later and a pinned k3s v1.37 image):

```bash
k3d cluster create smoke \
  --k3s-arg '--kubelet-arg=feature-gates=KubeletInUserNamespace=true@server:0'
```

Without the `KubeletInUserNamespace` gate the kubelet refuses to start in the
dev container's unprivileged-cgroup environment. `envctl create` passes this
flag for you.

## Lifecycle

```bash
k3d cluster list                    # what exists
k3d cluster delete smoke            # tear down (kubeconfig context goes with it)
k3d cluster delete -a               # nuke all local clusters
k3d kubeconfig get smoke > /dev/null  # context is written to the default kubeconfig on create
```

Clusters are disposable by design — state you care about belongs in the app's
persistence layer, not in a local cluster. Deleting and recreating is the
standard reset.

## Image pulls

A cluster managed by `envctl` pulls private images with the git provider token. On a local cluster `envctl` takes it from `GHC_PAT` when set, otherwise from [`devenv-get-provider-token`](./Additional-Tooling.md#devenv-get-provider-token), and failing that asks for it. The pull credential needs no secrets file or key; a `git` placement or a platform release secret still does. The token ends up in a secret inside the cluster; set `GHC_PAT` to a narrower one if that matters.

## Working with a cluster

- `kube-set-context` lists/switches contexts — k3d contexts appear as
  `k3d-<cluster>` and are selected like any other context. It rewrites the
  kubeconfig's current context, so every later `kube-*` call that names no
  context follows the switch.
- Every `kube-*` wrapper takes `--context NAME` and applies it to every kubectl
  call it makes, name resolution and listing included (`kube-intercept` also
  passes it to `telepresence connect` and `telepresence helm install`, and with
  `--context` it attaches only to a daemon that reports that same context —
  otherwise it refuses before anything mutates the cluster and names the quit-and-retry
  step, which ends the daemons of the user's own session). Name the context on each call instead of
  relying on the active one: `kube-logs --context k3d-smoke -n prod myapp`. The
  flag goes before the resource word (some wrappers also accept the spaced
  `--context NAME` form directly after it); a `--context` among the arguments forwarded to the final
  kubectl call is refused as usage (it would target a different cluster than
  the resolution did), while one after the command in `kube-pod-exec` or
  `kube-pod-console` belongs to that command. `kube-set-context` takes no
  `--context`, since it is the switcher. Confirmation prompts for scale, restart
  and delete name the context actually targeted.
- `k9s` opens the terminal dashboard over the current context; point it at any
  context directly with `k9s --context k3d-smoke` (or `kube-set-context` first).
  Launching k9s from a non-interactive shell (script, agent) traps the terminal
  in the alternate screen buffer — wrap in `script`/`timeout` with output
  redirected, or prefer the `kube-*` read wrappers in scripted contexts.
- Port access: k3d's load balancer maps cluster ports to the container's
  localhost (`-p 8080:80@loadbalancer` at create time). For ad-hoc access to
  a specific pod, use `kube-forward-ports` — forward when you need one pod,
  create-time LB mappings when a service needs a stable local port.
- Traffic interception (route cluster traffic to a local listener) is
  `kube-intercept` — see the Kubernetes Tools section of
  [Additional-Tooling.md](Additional-Tooling.md).
- Read surface for diagnosis: `kube-events` (event stream — all namespace
  events, or one resource's via a name fragment: `kube-events myapp -n prod`),
  `kube-describe` (detailed object state; `-k pod|deployment|statefulset`),
  `kube-top pods|nodes` (resource usage), and `kube-rollout
  status|history <deployment>` — all single-match by name fragment, all
  forwarding trailing kubectl flags verbatim. `kube-rollout` is read-only by
  design: restart/undo are mutations and are refused (use the mutation
  wrappers, which carry confirm-guards).
- AI sessions doing this work end-to-end (diagnosis, class-aware mutation)
  should run via `/devenv-operate` — its toolbox (`ops-orient` for
  discovery, `command-tier` for the caution oracle, `env-scan` to check
  that a kube context reaches the cluster its domain repo declares) is
  documented in
  [Skills.md § /devenv-operate](Skills.md#devenv-operate).

## Troubleshooting

- **Cluster create hangs / nodes never Ready** — almost always missing
  cpuset delegation (see Prerequisites); the container-start warning names
  the same fix.
- **Privileged containers fail with `mount src ... ENOENT`** — stale `/dev`
  bind-mounts; `container-start.sh` sweeps them automatically, a container
  restart applies the sweep (see
  [Dev-container-environment.md — Troubleshooting](Dev-container-environment.md#troubleshooting)).
- **Intercepts need a Service** — telepresence intercepts a *deployment* and
  require a named container port plus a Service in front of it; see
  `kube-intercept --help`.
