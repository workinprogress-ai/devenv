# Acceptance Cases Guide

How to author the prose acceptance cases that accompany a specifications document (Phase 4 of `/devenv-write-specifications`). A case makes a specification item's acceptance criteria concrete enough to be checked against a running system.

**Which standard governs.** If the project already has an acceptance-case standard (for example `docs/Acceptance/README.md` beside its specifications), that standard governs and this guide yields to it wherever the two differ. This guide is the default for projects that have none.

## Purpose

A specification item states what the system does and how we know it is done, in acceptance criteria written for readers. A case turns each criterion into steps a person or a test can follow and outcomes that can be observed. Cases are written in prose, reviewed and approved like any other document, and are the source of truth for acceptance tests: automated tests are generated from approved cases, never the other way around.

## Location and naming

- Cases live in `docs/Acceptance/{PREFIX}/{ITEM}.md` beside the specifications document, for example `docs/Acceptance/FNL/FNL-004.md`.
- `{ITEM}` is a specification item ID and `{PREFIX}` is the item ID's letter prefix.
- One file per specification item. A sub-item (for example `LIN-001.1`) gets its own file beside its parent (`docs/Acceptance/LIN/LIN-001.1.md`), not a section inside the parent's file.
- A path is derived from an ID and never looked up, so a file does not move once created.
- Each area folder holds an `Index.md` (see [Indexes](#indexes)).
- `docs/Acceptance/Index.md` is the master index with one row per area (see [Indexes](#indexes)).

A criterion is referred to as `{ITEM}:AC{n}` (for example `FNL-004:AC2`): the item ID, a colon, and the criterion's `ACn` label in the specification.

## Case structure

Each file holds the cases for one item. A case has the ID `TC-{ITEM}-{NN}` (for example `TC-FNL-004-01`), where `{NN}` numbers the item's cases from `01`, and carries these parts, in this order:

| Part | Content |
|---|---|
| **Summary** | One or two plain sentences saying what the case demonstrates and why it matters. Orientation only: it adds no outcome, and if it disagrees with Then, Then governs. |
| **Covers** | The criteria the case makes concrete, as links: each `ACn` entry links to the covered specification item's heading in the specifications document — for example `FNL-004:AC2` rendered as a markdown link to that item's heading, with the relative path from the case file to the specifications document. A case covers one or more criteria of its own item. |
| **Given** | The starting state, as named fixtures (for example "a Draft FNOL"). A fixture creates its own state and removes it afterwards; a case never describes setup or teardown steps. |
| **Steps** | Numbered actions, each performed by a user through the interface. |
| **Then** | The observable outcomes. Each outcome is tagged with the ID of the criterion it demonstrates. An outcome that cannot be stated as an exact value, and so needs a reviewer's or a model's judgement, is marked *(judgement)*. |
| **Evidence** | What a run must capture so a reviewer can see the outcome without rerunning it, such as a screenshot of the resulting status. |

## Rules

- **Every criterion is covered.** Every criterion an item lists is covered by at least one case; a case with no Covers entry is incomplete.
- **Linkage runs both ways.** Every case ties to its specification item and to at least one existing criterion, and every Covers entry and Then tag resolves to a label that exists in that item. Every criterion has at least one case. A case that cannot be tied to a criterion is not written.
- **Traceability is navigable in both directions.** Every case's Covers entries and its specification item's Acceptance cases line are markdown links in both directions, and every link target exists (see [Traceability](#traceability)).
- **Every case has an Evidence entry.** Evidence says what a run must capture so a reviewer can see the outcome without rerunning the case; a case without it is incomplete. A project standard that differs governs.
- **A case only makes a criterion concrete; it never adds behavior.** Every outcome must follow from the criterion it is tagged with. If a case needs behavior the specification does not state, the specification changes first, then the case.
- **Meaning changes only in the case.** A change to what a test expects is made in the approved case and then carried into the test. Mechanical repairs that do not change meaning (a selector, a timing fix) may go straight to the test code.
- **Expected outcomes come only from the approved case's Then**, never from its Summary, the application's source, or an earlier run.
- **Cases drive the interface, not the services.** A case reaches its starting state through the named fixtures in Given, and its steps are what a user does. It never calls an endpoint.
- **One review unit.** An item's file is reviewed and approved as a whole before tests are generated from it.

## Given names

Name fixtures in plain words and keep one name per starting state across the whole document ("a Draft FNOL", not "a draft FNOL record" in one case and "an open FNOL" in another). This guide does not define a fixture catalog: record the names used so the owner of the test harness can build them.

## Indexes

Cases must be navigable at a glance, from the top down and from a case back to the specification.

- **Area index.** Each `docs/Acceptance/{PREFIX}/` folder holds an `Index.md` with one row per case: the case title with its covered criteria, a link to the specification item the case covers, and a link to the case's heading in its file.
- **Master index.** `docs/Acceptance/Index.md` holds one row per area linking to its area index, optionally with item, case, and criterion counts.
- **Maintenance.** The indexes are part of the case set: adding, renaming, or removing a case updates its area index in the same change, and a new area updates the master index.

Example area-index row:

```markdown
| TC-FNL-004-01 — Close a Draft FNOL without a claim (`FNL-004:AC1`) | [FNL-004](../../Specifications/Specifications-fnol-001.md#fnl-004-close-a-draft-fnol-without-a-claim) | [TC-FNL-004-01](FNL-004.md#tc-fnl-004-01) |
```

## Traceability

The case set is traceable in both directions — a reader can travel from the specification to every case that covers a criterion, and from any case back to the specification item. Three artifacts carry this:

1. **The case file** opens with a link to its specification item, and every Covers entry links to that item's heading in the specifications document.
2. **The area index** carries a Specification column linking to the covered item (see [Indexes](#indexes)).
3. **The specification item** carries an `Acceptance cases:` line after its acceptance criteria (before `Dependencies`), listing each covering case as a link.

Anchor limits are part of the design: criteria are plain list entries with no headings, so links target the item heading — not the criterion — on both sides. An `Acceptance cases:` line is current state, not change narrative, so the specifications document's target-state rule is not broken by adding it.

The case files, the indexes, and the specification `Acceptance cases:` lines must stay in step: adding, renaming, or removing a case updates all three in the same change. When the set is larger than a handful of files, prefer regenerating the indexes, Covers links, and `Acceptance cases:` lines with a deterministic script over hand edits — the three artifacts drift silently when edited by hand, and a generator also surfaces criteria with no case. In this configuration the generator's output is proposed for approval like any case edit.

## Worked example

Illustrates the structure only.

> **TC-FNL-004-01 — Close a Draft FNOL without a claim** (item: FNL-004, linked)
>
> **Summary:** A claims tech closes an FNOL that never became a claim and records why, so the reason is kept with the FNOL.
>
> **Covers:** FNL-004:AC1, as a link to the item's heading in the specifications document
>
> **Given:** a Draft FNOL.
>
> **Steps:**
>
> 1. Open the FNOL.
> 2. Choose to close it without a claim.
> 3. Enter a reason and confirm.
>
> **Then:**
>
> - The FNOL's status shows *Closed without claim*. (`FNL-004:AC1`)
> - The reason, the user, and the time of closing are shown. (`FNL-004:AC1`)
>
> **Evidence:** a screenshot of the FNOL after closing, showing its status and the recorded reason.
