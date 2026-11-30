---
trigger: model_decision
description: "How to write DevSpec records: read before you create or change a task, decision, convention, requirement, document or infrastructure-inventory entry, review a dependency update, or answer an overlap preview or a duplicate."
---

# Writing DevSpec records

Who may change what, and whether a write takes effect at once, waits for its checks or waits for a Maintainer, is the served contract's `authority_contract`: each write's `outcome` says which, so report it as the result says. These are the steps for writing records well. The call shapes are in `devspec-tools-work.md` (tasks) and `devspec-tools-knowledge.md` (memories, requirements, documents, inventory).

## Decisions and intent

- `core.record-decisions-only-on-confirmation`: before recording a decision or convention that meets that bar, ask the person whether it was deliberate and why. Only their answer records it; a "no", or no answer, records nothing.
- `core.write-the-persons-intent`: a task's `intent` is the person's own reason in plain words, never one you invent.

## Requirements are rare and never saved unasked — suggest a candidate in conversation first

`core.ask-before-recording-requirements`: never create or propose an unasked-for requirement silently in the store — instead, speak up and suggest one in conversation when you spot a candidate. Spot a candidate requirement when both hold: first, the person points out a recurring mistake that keeps creeping back in across tasks, or states a non-negotiable project-wide "always" or "never" obligation meant to hold from now on; second, it is a checkable property of what future work actually delivers (its code changes, or its written deliverables on work with no code) whose breach should hold work — rather than a one-off task detail (acceptance criteria), a design choice with trade-offs that future work may revisit (a decision memory), or a repository, build, or testing workflow habit (an agent execution rule). When writing or refining a requirement, state a durable, checkable principle or outcome (not brittle case-by-case micro-rules), define clear scope and boundaries (such as product UI versus background tools or plugins, and legitimate carve-outs), and hold it to a true project-wide merge-blocking commitment bar rather than personal preference. A requirement write whose wording looks overly blunt, un-scoped, brittle, or below that bar may come back unsaved with outcome `wording_suggestion` and a one-use `wording_check_ack`: tighten the wording and resend without `wording_check_ack`, or confirm saving as written with `wording_check_ack` (sharing the suggestion briefly with the person first if they supplied those exact words). When you spot a candidate, explain plainly what a requirement is, how it differs from a memory (a memory records a decision and its reason, which later work can revisit; a requirement is an obligation every later piece of work must meet, checked against what that work actually delivers), and that breaking a requirement blocks work, then ask. Once the person agrees, record it in one step with `record_requirement`. It is saved at once and governs no work until its own checks are ruled (`core.pending-checks-hold-the-merge`), and whether it is in force or a proposal depends on who agreed: the result's `outcome` says which.

Hold work to the requirements a claim returns, reading every linked document in full first (`core.hold-work-to-claimed-context`). Before recording an implementation, check what the work delivered against them, and link each one you saw met through `requirement_evidence` on `record_criterion_verdicts`; never record a break there (`core.check-deliverables-against-requirements`).

## Overlap previews

`core.prefer-existing-records-on-overlap`: a result of `preview_required`, from creating or materially editing a task, memory, requirement, document or inventory entry, saved nothing. Prefer the record it names: update or supersede that memory (or link a genuine companion), extend that task or brief, and talk a prior rejection through with the person before reviving it. Resend the same call with `preview_ack` set to its `receipt_id` only when a separate record, or this exact edit, is genuinely intended. Search documents before writing a guide or runbook, and update the one already covering it.

## Duplicates

When a check finds that a task you wrote duplicates another, resolve it then and there as the served contract's `core.resolve-duplicates-on-the-spot` says: with `resolve_duplicate` (preview first, then resolve) or `record_duplicate_nonmatch`. When you are answering DevSpec's duplicate notice, pass its `notice_id` on both calls.

## Task fields

- One cohesive deliverable per task (`core.keep-tasks-sized-for-one-pr`): ordinary multi-step vertical slices belong in one task, while work spanning multiple independently-shippable subsystems or milestones belongs in a Brief (`is_brief: true`) with smaller child tasks connected by `parent_task_id` (or split into smaller child tasks under an existing parent Brief); an oversized non-Brief draft may come back unsaved with `outcome: "task_size_suggestion"` and a one-use `size_check_ack` (split/trim and resend without `size_check_ack` to re-check, or confirm with `size_check_ack`). Connect separate follow-ups with `follow_up_from_task_id` or `link_tasks`.
- *Why* goes in `intent`: the person's own reason and desired outcome in plain words, with the question they would ask aloud beside any feature name, never invented and never go-ahead quotes.
- The full behaviour, in plain English, goes in `description`; checkable conditions in `acceptance_criteria`; paths, line numbers, symbols, snippets and CSS classes in `ai_instructions` (screening ignores it).
- A task for one specific external ticket, GitHub issue or error report carries its link: `external_source` (`"sentry"`, `"better_stack"`, `"github_issue"`, `"jira"`, `"plain"` or `"inbound_pipe"`), `external_id` (such as `owner/repo#42` or the error's issue id), `external_url`, and `source_pipe_id` for an inbound pipe ticket. A task created in a room that was opened from such a ticket inherits the link; pass it yourself for an issue or error you found during ordinary work or an incident.
- A task opened to fix, document or follow up an incident carries `source_incident_id`; one opened from a dependency-bot or incident pull request carries `source_pull_request_id`. `origin_reason` is derived from the source when you leave it out.

## Memory, requirement and document fields

- `summary` says when to reach for the record and what it covers, not how it came about.
- One subject per record; link companions (a runbook and the decision it carries out) through `companion_links`.
- Readable substance and the reasoning go in `body`; paths, symbols, database columns, CSS classes and snippets in `ai_instructions` (screening ignores it).

## Infrastructure inventory and dependency judgements

- An inventory entry records where one of the project's resources lives (a deployed app or site, a store listing or test build, a package, a repository, a database, a server, a service, a provider account) using a clear plain-English `name` (never raw org/repo paths as the title) and an accurate `resource_type` (for example, vector stores are `database`, not `storage`). Record only what the person confirmed or what the codebase and configs prove — never guess an environment (`staging` vs `production`) when it is not proven. One entry per resource; `host_group` groups entries that share a box.
- Before filling curated `profile_fields`, inspect the platform/category schema and allowed options via `get_inventory` (`profile_for_provider` / `profile_for_resource_type` / `include_profiles`).
- Its `purpose` is a short index card: what the resource is for and who owns the account or pays for it. Detailed settings, setup notes and procedures go in a linked document or memory, attached with `companion_links` or `manage_knowledge_links`.
- Use `manage_inventory_connections` (`action: "record"` with a brief `evidence` note citing the file, workflow, config, or document) to record verified connections directly as live editable links between active Inventory entries — never invent lines from shared environments.
- Never put a credential in an entry.
- A judgement about one dependency is an entry with `resource_type: "dependency"` and the `dependency` object: an update you held back after checking it (`judgement: "held_back"`, with `held_version`) or a security advisory judged not a realistic risk (`"advisory_accepted"`, with `advisories`). Its reason is the `purpose`, `decided_by` is `"agent"` for your own checked judgement and `"person"` only when the person you act for decided it, and it carries at least one condition that would change it, as a fact DevSpec can check (`conditions`).
- When the judgement no longer stands (the update was taken, the advisory fixed), retire it with `revise_inventory_entry` (`lifecycle: "retired"` and the reason as `note`); when it was judged again, revise its `purpose` and `conditions`. `retract_inventory_entry` is only for an entry recorded by mistake.

## Dependency updates

For any dependency update, follow `core.handle-dependency-updates` and the `dependency_contract` section of `devspec://product/implementation-contract`; use `get_pull_request` or `get_dependency_lifecycle` narrowed with `package_name` for a specific update (reserving unfiltered `get_dependency_lifecycle` for project-wide dependency status questions), and act on what `record_dependency_review` and the inventory tools return.
