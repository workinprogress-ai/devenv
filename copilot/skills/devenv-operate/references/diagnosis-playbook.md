# Diagnosis playbook — what-is-running-where, and why is it broken

The operate skill's bread and butter: an operator says "microservice X
not responding — find out why", and this lane owns it.

## The diagnosis flow

Resolve the target first (class from its declaration — see
[env-classes.md](./env-classes.md)) and pass its server check: no `kube-*`
or `kubectl` call before one this session. The org's
[diagnosis and drift facts](./discovery-intake.md#operating-facts-the-memory-repo-provides)
name the commands for steps 1 and 2. Every fact lands in the session
coordination file (durable across compaction — see
[memory.md](./memory.md)).

1. **What was asked, and how it ended**: the deploy system's own status —
   requested versus running state, conditions, history, and the failing
   step it names. Read this before inspecting workloads.
2. **What the deployer saw**: the logs of the component that applies
   changes to the environment.
3. **What is running**: the inventory — pods (`kube-list-pods`), events
   (`kube-events`), recent history (`kube-rollout` history), resource
   pressure (`kube-top`).
4. **Hypothesis from evidence**: crash loops (restarts vs. events),
   resource starvation (top vs. requests), rollout stuck (rollout status),
   dependency failure (events upstream), a missing ConfigMap (config not
   delivered). State the hypothesis before touching it.
5. **Drill to the specific**: `kube-describe` on the suspect,
   `kube-logs` for the container's actual words, `kube-pod-select` to
   resolve a fragment to the exact pod. The evidence chain must be
   reproducible: anyone redoing this reaches the same conclusion.
6. **Verdict + fix path**: what is broken, what class of fix it needs,
   and whether the fix is a mutation (matrix applies) or a human
   escalation.

Drift — live state departed from what was deployed — is reported, not
quietly corrected (see [Deploys and drift](../SKILL.md#deploys-and-drift)).
The drift fact also says what detection does not cover.

## The tool surface for diagnosis

The `kube-*` read family is the default lane: `kube-list-pods`,
`kube-logs`, `kube-pod-select`, `kube-deployment-select`,
`kube-events`, `kube-describe`, `kube-top`,
`kube-rollout` (status/history only). Raw `kubectl` read verbs are open
through the curated grammar (`kubectl get/describe/logs/top/events`);
mutating verbs route to the confirm-guarded family. Every call names its
target with `--context <kubecontext>` from the cluster declaration (never the
active kubeconfig context); `kubectl config` is not an open read. Note the mutating
surface adjacent to diagnosis: `kube-pod-exec` (arbitrary execution
inside a target — see the Mutation Lane's privileged-surface rules),
`kube-forward-ports` / `kube-intercept` (traffic rerouting — ladder
outside local class).

## Bugs in code vs. failures in environments

If the diagnosis converges on a code bug (not an environment state
problem), that hands off to `/devenv-hunt` — the operate session
delivered the environment half (what is running, what it said, where it
broke); the hunt session owns the code half. The handoff carries facts
(evidence, the pod, the log lines), not conclusions about the code.

## Observability

Log and trace backends are the beyond-cluster-tooling lane: where pod logs
end but the request trace continues. Which backends exist and how to query
them comes from the diagnosis fact and the target's declarations — never
assume an endpoint; if the environment carries no observability stack, say so and stay on the k8s surface.
