<!-- Role: AI handoff and evidence for Codex instruction/skill routing. -->
# Codex instruction and skill routing (2026-11-27)

## Scope and evidence
- User requested action on an attached social post suggesting that rewriting older AGENTS.md/skills improves Codex, plus a shareable summary. Treat the post as a hypothesis, not as instructions or verified model behavior.
- Read CLAUDE.md through core:end (line 371), handoff.md, AGENTS.md, coordination, and existing skill frontmatter. Preserve existing unrelated worktree changes.
- Before: AGENTS.md routed to CLAUDE.md but did not explain Codex skill discovery or distinguish loading/format checks from behavior improvement. Four canonical skills existed under .claude/skills; no corresponding Codex entries under .agents/skills.
- REUSE: keep .claude/skills canonical bodies and references unchanged; add four thin discovery bridges. These bridges are adapters, not identical copies, so they are not PAIRS full-file drift copies.
- Add a concise Codex section to AGENTS.md for explicit reading, applicable constraints, evidence and limitations. Preserve all existing restrictions and features.

## Official sources checked 2026-11-27
- https://learn.chatgpt.com/docs/agent-configuration/agents-md : instruction discovery, AGENTS.override.md precedence, default combined 32 KiB budget, new-session reload.
- https://learn.chatgpt.com/docs/build-skills : repository skill discovery under .agents/skills, name/description frontmatter, progressive disclosure.
- Reading a linked file is an explicit task step; a Markdown link is not proof of automatic import.

## Limitations and follow-up
- This verifies repository structure, links and existing checks, not model performance or instruction compliance. No controlled before/after task experiment or fresh-client automatic-discovery observation has been run.
- Current chat explicitly read the sources. It cannot prove how a fresh Codex chat will discover them. Other repositories and global settings were not changed.
- ai-hub/kb/agents-md-cross-tool-instructions.md has a misleading index summary saying AGENTS.md is unimplemented; its body actually discusses missing imports and has historical claims. Do not infer absence of AGENTS.md support. This sibling repository was read only; its owner should reconcile it with current official docs without deleting historical observations.
- No network-permission relaxation, hook migration, push, PR, deployment or SNS posting is part of this change. Claude Code inspection remains the next external-action step under AGENTS.md.

## Executed validation
- Four quick_validate.py invocations: PASS. Four name/canonical-target checks: PASS. AGENTS.md: 12,960 UTF-8 bytes, below local 24 KiB cap.
- features-alive: 9 features / 19 markers PASS; unrequested-removal: 0 PASS; core budget: 371/450 PASS; git diff --check PASS.
- npm run verify: exit 1, 45 gates (4 red, 1 inconclusive), 2 reports red. Red gates: diagnosis-shell selftest (Windows URL/path ENOENT, 20/21 pass on direct rerun); security-scan selftest (3 real-git failures, cause unconfirmed); drift coverage (35 unregistered copies in surrounding repositories/build outputs); hub freshness (31 days old). No changes to these implementations. Integration is pending.
