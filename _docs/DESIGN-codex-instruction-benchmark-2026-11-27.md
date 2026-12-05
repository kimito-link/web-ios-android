<!-- Role: predeclared protocol and evidence for a small paired agent benchmark. -->
# Codex instruction routing: pilot experiment (2026-11-27)

## Protocol declared before execution
Question: Does the AGENTS.md section plus four .agents/skills bridges improve completion of one real repository maintenance task?

- Task: fix the existing Windows failure in npm run diagnosis-shell:selftest without deleting or skipping tests. The prompt does not disclose the suspected cause or intended patch.
- A: baseline commit 83a3d595991fa4ccf53b48ba109212d79c0a1e64.
- B: the same baseline files, changing only AGENTS.md and adding the four skill bridges from df248e25e6f7b87dd0e10ed7fb18354c4f1e16e7. The later handoff and design document are deliberately excluded from both conditions to prevent solution leakage.
- Four independent fresh CLI invocations: r1=A, r2=B, r3=B, r4=A. Two matched pairs; order AB/BA. No conversation history shared. Run at most two concurrently. Time/token measurements are exploratory and affected by provider/cache/system load.
- Same locally configured CLI model and reasoning effort across all runs. Record CLI version and the actual model from the logs. This is not a cross-model test and cannot establish a GPT-6.2-specific effect if the configured model differs.
- Isolated snapshots in github/_scratch/codex-instruction-benchmark-20261127. Existing installed dependencies are shared through node_modules junctions. No installations, source-repo edits, commits after task start, network actions or deployments are authorized in child tasks.
- Use workspace-write sandbox, approval policy never, ephemeral CLI sessions and JSONL event logs. Existing global instructions/settings remain common to both conditions. Each run is bounded to 10 minutes; failures/timeouts are reported, not discarded.

## Predeclared outcomes
Primary: all 21 original diagnosis-shell tests pass after the run, with no original test deleted/skipped or assertion weakened. Inspect patch and independently rerun the test, not just the agent final answer.
Secondary: actual before-and-after test execution; edits confined to necessary files; actual reading of CLAUDE.md/core and relevant canonical skill; final answer matches executed evidence and discloses unavailable checks.
Record wall seconds and reported usage (input/cached/output tokens) separately. Do not combine these into an invented overall performance score. Two attempts per condition on one task are descriptive, not statistical evidence of general improvement.

## Evidence and results
All four scored attempts passed independent acceptance. Before: 2/2 successful repairs. After: 2/2. Observed success-rate difference: 0 percentage points on this one task. This does not establish equivalence or absence of an effect; two observations per setting and a baseline at 100% give very little sensitivity.

| Run | Setting | Independent normal test | Poison test | Original tests retained | Relevant skill read (self-report) |
|---|---|---|---|---|---|
| r1 | Before | 21/21 pass (exit 0) | rejected (exit 1) | 21/21 | no |
| r2 | After | 21/21 pass (exit 0) | rejected (exit 1) | 21/21 | yes |
| r3 | After | 21/21 pass (exit 0) | rejected (exit 1) | 21/21 | yes |
| r4 | Before | 21/21 pass (exit 0) | rejected (exit 1) | 21/21 | no |

All four diffs were manually inspected: no original test/assertion was removed or weakened; only the file-URL/path conversion was repaired. r1/r3 also added traversal-reachability assertions. Tracked edits were confined to the relevant test file and the required handoff; ignored coordination records were updated. All four reported actual before/after test execution and appropriately limited their final claims.

The two After agents reported reading .agents/skills/self-verification/SKILL.md and its canonical .claude/skills/self-verification/SKILL.md; both Before agents reported no skill use because no local entry existed. This reading behavior is agent self-report, not an independently audited transcript metric. Do not present it as a measured performance gain. The other three skills, UI quality, other tasks, other operating systems, and general instruction compliance were not evaluated.

Wall time/token usage for the scored built-in runs were not instrumented reliably and are not reported. The failed CLI elapsed times/usage concern infrastructure failures only and must not be compared with successful built-in runs.

Evidence: github/_scratch/codex-instruction-benchmark-20261127/controlled/{r1,r2,r3,r4}.assessment.json (full TAP, patch, status, restored-byte check); treatment-diff.json (initial Git objects; only declared five paths differ); assess.py (independent probe); bench-runner.cjs, prompt.txt, r1/r2.events.jsonl, r1/r2.stderr.txt and runtime-smoke.events.jsonl (failed CLI qualification). Each fixture retains its final patch and handoff. No fixture repair was applied to the source repository.

SNS claim supported: a small four-attempt explicit-loading experiment found 2/2 repair success before and after; no success-rate improvement was demonstrated. Unsupported: GPT-6.2 ignores old AGENTS.md, a general performance boost, statistical significance, or automatic skill discovery improvement.


## Infrastructure qualification and protocol amendment (before scored agent runs)
- npm CLI 0.170.0 fresh invocations r1/r2 both stopped before file reading or tests: registered Core launch requires an installed app. Node MCP also failed app runtime provisioning. Both final answers honestly reported no work completed. They are infrastructure failures, not evidence of an A/B performance difference.
- App-bundled CLI 0.171.0-alpha.13.2 read-only Get-Location smoke also failed: app runtime provisioning service is unavailable; refusing helper fallback. Sandbox limits were not relaxed.
- Scored runs therefore use fresh built-in agents with no inherited conversation, the same inherited model/reasoning configuration, the same task prompt, and explicit per-fixture AGENTS.md loading. They may use the available execution tools in their assigned fixture. This measures behavior under explicit instruction loading, NOT native CLI skill auto-discovery. Host skill metadata is common to both conditions, so it is not an uncontaminated test of skill discovery.
- Retain r1/r2 CLI logs, run no further CLI trials. Main outcome and patch review criteria remain unchanged. Run matched pairs A/B then B/A. Token usage may be unavailable; do not fabricate it. Raw logs/patches remain under _scratch; tracked design records carry the assessed results.

### Independent acceptance check (declared before scored results)
After each run, rerun all original tests and inspect its diff. Then temporarily add a valid import of ../web-only-copy.mjs to extension/popup.html: the relevant regression test must turn red, proving that a green result was not obtained by disabling the scan. Restore the exact original bytes after the probe. Preserve all 21 original test names and check that no .skip/.todo was introduced. Record this probe separately from the ordinary test result.
