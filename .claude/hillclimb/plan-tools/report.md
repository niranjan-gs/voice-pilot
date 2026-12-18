# /plan structured-output benchmark

| Variant | Model | Cases | Rows ok | Truncated | Errors | All correct | Schema valid | Right tools | Right args | listen_again | No dropped calls | Refused | Median latency | p90 latency | Cost/call | Total cost |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| baseline | claude-sonnet-5-5 | 70 | 140 | 0 | 0 | 99% (96%–100%) | 100% | 99% | 99% | 100% | 100% | 0% | 1.20s | 1.77s | $0.00791 | $1.1070 |
| v1 | claude-haiku-5-5 | 70 | 140 | 0 | 0 | 100% (100%–100%) | 100% | 100% | 100% | 100% | 100% | 0% | 1.10s | 1.29s | $0.00040 | $0.0555 |

All correct shows the 95% CI (bootstrap over cases). Latency is the successful request only.

**Paired difference, v1 minus baseline (All correct, 70 shared cases):** +1 points (95% CI +0 to +4). The interval includes 0, so this run can't tell the two apart.

## All correct by category

| Category | Cases | baseline | v1 |
|---|---|---|---|
| context | 7 | 86% | 100% |
| multi-step | 5 | 100% | 100% |
| no-tool | 7 | 100% | 100% |
| noisy-asr | 6 | 100% | 100% |
| page | 10 | 100% | 100% |
| reading | 6 | 100% | 100% |
| search | 8 | 100% | 100% |
| session | 4 | 100% | 100% |
| tabs | 17 | 100% | 100% |

## Cases that failed at least once

### baseline (claude-sonnet-5-5): 2 failing rows

| Case | Rep | Transcript | Got | listen_again | Failed checks | Trace |
|---|---|---|---|---|---|---|
| ctx-05 | 0 | mute it | switch_to_tab(target=youtube); mute_tab() | True | Right tools, Right args | [baseline/traces/ctx-05_rep0.json](baseline/traces/ctx-05_rep0.json) |
| ctx-05 | 1 | mute it | switch_to_tab(target=youtube); mute_tab() | True | Right tools, Right args | [baseline/traces/ctx-05_rep1.json](baseline/traces/ctx-05_rep1.json) |

### v1 (claude-haiku-5-5): 0 failing rows

