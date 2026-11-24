---
name: deep-research-report
description: >-
  Coordinate in-depth, multi-source research that ends in a standalone, cited report. Use for full
  research reports, literature reviews, or investigations that benefit from separate lines of
  inquiry. Skip quick lookups and short cited comparisons; use research-brief for the latter.
---

# Deep research report

1. **Scope the investigation.** Define the question, time and geographic bounds, and what the report
   needs to resolve. Ask about missing details only if the answer would change the research. Split
   the work by evidence needed, not by arbitrary section count. Identify findings that need
   independent corroboration and assign that explicitly.
2. **Choose the output.** For a standalone report, use the requested destination or
   `reports/<topic>.md`, with supporting notes in `research_notes/<topic>/`. Choose a topic name
   that does not collide with either an existing report or a notes directory. For an update, read
   the earlier artifacts but leave them untouched unless replacement was requested. If the user
   wants chat only, collect findings in worker responses and skip file writes.
3. **Gather evidence.** Dispatch independent questions in parallel when the runtime supports it and
   workers have source access. Give each worker its question, scope, source constraints, the
   [evidence instructions](references/evidence.md), and a unique notes path or a request to return
   notes in chat. Workers do not delegate. If workers cannot search or write, use the lead for those
   steps; do not create multiple workers just to meet a quota.
4. **Review coverage and synthesize.** Read the notes, check for conflicting findings, and take one
   targeted follow-up pass if a missing fact could materially change the report. Assign one writer
   the original question, the notes and any earlier report, and the
   [report instructions](references/report.md). If there is no writer tool, synthesize directly.
5. **Verify and deliver.** Read the finished report. Confirm the conclusion answers the question,
   the consequential claims have citations that support them, and unresolved gaps are visible. Give
   the user a short takeaway and the report path, or deliver the report in chat if requested.
