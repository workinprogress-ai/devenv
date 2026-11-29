# Guided Walkthrough Protocol

The shared shape of a walkthrough stop: how a skill shows one piece of code, a finding, or a change so the user can judge it. A full guided tour — an itinerary with modes, marks, and a ledger — belongs to `/devenv-chat`. Pair, delegate, review, and address-pr-comments run *limited* walkthroughs of a single stop, under this protocol.

A walkthrough is read-only: it explains and shows, it never edits.

## Handback walk-through lane (pair, delegate)

When the user asks to walk through the *whole* of a hand-back's changes — the diff, a phase, several findings — and leave feedback along the way, that is a chat tour, not a limited walkthrough: it needs a route, coverage over every changed hunk, and a ledger to collect the flags in. Pair and delegate do not grow it in place; they hand off to `/devenv-chat` and park:

1. **Park.** The run parks its registry section per the [session coordination contract](./session-coordination.md) — a `next:` line for the resume point plus a `tour: <ledger-file>` pointer once the ledger exists. Pair parks for the walk-through exactly as it parks for a pairing session.
2. **Emit the copyable handoff.** The run gives the user a markdown handoff block per the [Skill Handoff Protocol](./skill-handoff-protocol.md) whose invocation line is the `/devenv-chat` tour (`walk me through <source>` wording naming the plan/diff), carrying the user's own words, the artifact references (plan path, registry pointer), and the owed obligations — resume is the executor's, and the ledger is input, never authorization. Chat is read-only, so forking the session or a new one are both fine; the block makes either work.
3. **Stay dormant until the user's word.** The executor session goes dormant; the chat tour runs in its own frame, collecting the user's 🚩 flags stop by stop into its tour ledger.
4. **Wake and read the ledger directly.** When the user says the tour is complete (back in the executor session), the run re-reads the registry and consumes the ledger through the [tour ledger handoff](./tour-ledger-handoff.md) — verify-before-acting, per-finding judgment, flags folded into tasks or the handback record, per the run's own gates. The flags are feedback to address, not a verdict; the run's normal decision gates still govern the fixing. The `tour:` pointer line is written by the run itself at wake (the ledger's `source:` key — `plan-diff:<stem>` for unreviewed delegated work — is what ties them), because chat may never edit a foreign registry section; the park line carries `next:` alone until then, and the wake writes the `tour:` line it consumed.

The chat tour never performs the fixes and the executor never hosts the tour: the boundary is the ledger. Chat's persona stays with chat; the executor stays in its own voice throughout the park and the resume.

## Stop anatomy

Every stop carries these parts, in this order:

1. **Where** — a navigable link to the code, `file:line`, following the [hotspot link location rule](../../_conventions.md#hotspot-bullet-format-shared).
2. **Why it matters** — one or two sentences on what this code is for.
3. **Drives / depends on** — what it calls or feeds, and what it relies on, each linked.
4. **Heads-up** — anything the user should weigh before judging (see [Heads-up callout](#heads-up-callout)); omit when there is none.
5. **What to look for** — the specific things worth checking.
6. **Your call** — **✅ fine · 🚩 flag · ❓ ask more · ⏭️ skip**.

## Show it before pointing at it

A stop is visual-first, so the user can take it in before opening any file:

- **Link** — the navigable `file:line` above.
- **Excerpt** — a short code excerpt in a language-fenced block, with its line range stated. It is re-read from the live file at stop time, never quoted from memory, and kept short (about fifteen lines; trim with `…` and say what was trimmed).
- **Illustration** — where it helps, a plain-text diagram in a fenced block: a flow, a dependency, a before and after. Plain-text diagrams render everywhere; use Mermaid only where the viewer is known to render it. An illustration that infers something not directly in the cited code says so.

## Heads-up callout

A heads-up is a plain-text callout marked ⚠️ that states the fact — for example, "the plan reserved this choice for you, and the run made it without a gate". The skill's personality never softens it or buries it in a joke; a change of voice is the signal that the user's attention is needed. The chat dialect, where one is in force, still governs the wording; only the personality drops.

## Limited single-stop walkthroughs

Pair, delegate, review, and address-pr-comments run a walkthrough when the user asks for one — "walk me through F5", "walk me through what you changed in phase 2". The skill shows the one stop (or the few stops that scope needs) in the anatomy above and answers questions in place. A limited walkthrough has no ledger, no modes, no marks that outlive the conversation, and no chaining.

The user's call is handled in the skill's own domain: a 🚩 in review becomes a finding or a fold-in candidate, in pair or delegate it becomes a task or a handback item, in address-pr-comments it becomes a thread disposition.

## Bright line

If a walkthrough needs a ledger — a route to resume, coverage that must be proven, or findings to hand to another skill — it is a chat tour, not a limited walkthrough. For pair and delegate at a hand-back, the [handback walk-through lane](#handback-walk-through-lane-pair-delegate) above is that move: hand off to chat, park, and consume the ledger on wake. For review and address-pr-comments, offer the move per the [Skill Handoff Protocol](./skill-handoff-protocol.md), instead of growing the walkthrough in place.

## Anti-patterns

- Quoting an excerpt from memory, or from a stale read.
- A wall of code where a short excerpt and a link would do.
- Presenting an inference in an illustration as if it were in the code.
- Recording the user's call on their behalf.
- Letting a single-stop walkthrough quietly become a tour.
- Hosting a feedback-bearing walk-through in the executor session instead of parking for the chat tour.
