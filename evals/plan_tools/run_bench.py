"""Benchmark the /plan structured output (voice transcript -> Plan) on one model.

Usage (from the project root, with the server's venv):
  server\\.venv\\Scripts\\python.exe evals\\plan_tools\\run_bench.py --self-test
  server\\.venv\\Scripts\\python.exe evals\\plan_tools\\run_bench.py --variant baseline --model claude-sonnet-5-5 --reps 2
  server\\.venv\\Scripts\\python.exe evals\\plan_tools\\run_bench.py --variant v1 --model claude-haiku-5-5 --reps 2
  server\\.venv\\Scripts\\python.exe evals\\plan_tools\\summarize.py

It calls the real entry point (server/llm.py: plan_command_with_response), so the system prompt, history and
browser-state rendering, the Pydantic Plan schema, and the server's argument validator are all exercised as shipped.
Output: .claude/hillclimb/plan-tools/<variant>/{results.jsonl, errors.jsonl, traces/, meta.json}
Re-running resumes: (case, rep) pairs already in results.jsonl are skipped.
"""

import argparse
import asyncio
import hashlib
import json
import random
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(HERE))

import anthropic  # noqa: E402
import pydantic  # noqa: E402

import llm  # noqa: E402
from grade import METRICS, grade, null_output, oracle_output  # noqa: E402
from schemas import PlanRequest  # noqa: E402

FLOW_DIR = ROOT / ".claude" / "hillclimb" / "plan-tools"
CASES_FILE = HERE / "cases.json"
HARNESS_FILES = [HERE / "run_bench.py", HERE / "grade.py", CASES_FILE, ROOT / "server" / "llm.py", ROOT / "server" / "schemas.py"]
SHA_FILE = FLOW_DIR / "_harness.sha256"
TRANSIENT = (anthropic.RateLimitError, anthropic.InternalServerError, anthropic.APIConnectionError)
MAX_ATTEMPTS = 5


def load_cases() -> list[dict]:
    data = json.loads(CASES_FILE.read_text(encoding="utf-8"))
    for case in data["cases"]:
        case["state_obj"] = data["states"][case["state"]]
    return data["cases"]


def harness_sha() -> str:
    h = hashlib.sha256()
    for path in HARNESS_FILES:
        h.update(path.name.encode())
        h.update(path.read_bytes())
    return h.hexdigest()


def check_harness(approve: bool) -> None:
    current = harness_sha()
    if approve:
        FLOW_DIR.mkdir(parents=True, exist_ok=True)
        SHA_FILE.write_text(current, encoding="utf-8")
        print(f"Harness approved: {current[:12]}")
        return
    if not SHA_FILE.exists() or SHA_FILE.read_text(encoding="utf-8").strip() != current:
        print(
            "The benchmark harness (runner, grader, cases, server/llm.py, server/schemas.py) is new or has changed\n"
            "since it was last approved. Review it, then re-run once with --approve-harness.",
            file=sys.stderr,
        )
        sys.exit(2)


def request_for(case: dict) -> PlanRequest:
    return PlanRequest(transcript=case["transcript"], state=case["state_obj"], history=case.get("history", []))


def usage_dict(response) -> dict:
    u = response.usage
    return {
        "input_tokens": u.input_tokens,
        "output_tokens": u.output_tokens,
        "cache_read_input_tokens": getattr(u, "cache_read_input_tokens", 0) or 0,
        "cache_creation_input_tokens": getattr(u, "cache_creation_input_tokens", 0) or 0,
    }


def trace_for(case: dict, out: dict | None, note: str = "") -> list[dict]:
    req = request_for(case)
    turns = [{"role": "system", "content": llm.SYSTEM_PROMPT}]
    for m in llm.build_plan_messages(req):
        turns.append({"role": m["role"], "content": m["content"]})
    body = json.dumps(out, indent=2, ensure_ascii=False) if out is not None else note
    turns.append({"role": "assistant", "content": f"```json\n{body}\n```" if out is not None else body})
    return turns


async def run_one(case: dict, rep: int, model: str, timeout_s: float):
    """Returns ("row", row) or ("error", error_row). Retries transient API errors with jittered backoff."""
    req = request_for(case)
    attempts = 0
    while True:
        attempts += 1
        start = time.perf_counter()
        try:
            out, response = await asyncio.wait_for(llm.plan_command_with_response(req, model=model), timeout_s)
            latency = time.perf_counter() - start
            if response.model != model:
                return "error", {"failure": "served-model-mismatch", "detail": f"asked {model}, served {response.model}",
                                 "model": response.model, "usage": usage_dict(response), "attempts": attempts}
            return "row", {"out": out, "response": response, "latency_s": round(latency, 3), "attempts": attempts,
                           "stop_reason": response.stop_reason, "status": "ok", "refused": False}
        except llm.LLMError as err:
            r = err.response
            if r is None:
                return "error", {"failure": "harness", "detail": str(err), "attempts": attempts}
            if r.model != model:
                return "error", {"failure": "served-model-mismatch", "detail": f"asked {model}, served {r.model}",
                                 "model": r.model, "usage": usage_dict(r), "attempts": attempts}
            status = "truncated" if err.kind == "max_tokens" else "ok"
            return "row", {"out": None, "response": r, "latency_s": round(time.perf_counter() - start, 3),
                           "attempts": attempts, "stop_reason": r.stop_reason, "status": status,
                           "refused": err.kind == "refusal", "note": f"{err.kind}: {err}"}
        except pydantic.ValidationError as err:
            # The response didn't validate into the Plan model: a schema failure, which is what we're measuring.
            return "row", {"out": None, "response": None, "latency_s": round(time.perf_counter() - start, 3),
                           "attempts": attempts, "stop_reason": "end_turn", "status": "ok", "refused": False,
                           "note": f"schema validation failed: {err}"}
        except asyncio.TimeoutError:
            return "error", {"failure": "timeout", "detail": f"over {timeout_s}s", "attempts": attempts}
        except TRANSIENT as err:
            if attempts >= MAX_ATTEMPTS:
                return "error", {"failure": "serving", "detail": f"{type(err).__name__} after {attempts} attempts", "attempts": attempts}
            await asyncio.sleep(min(30, 2 ** attempts) * (0.5 + random.random()))
        except anthropic.APIStatusError as err:
            return "error", {"failure": "serving", "detail": f"{err.status_code}: {err.message}", "attempts": attempts}


def done_keys(results_path: Path) -> set[tuple[str, int]]:
    if not results_path.exists():
        return set()
    keys = set()
    for line in results_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            row = json.loads(line)
            keys.add((row["prompt_id"], row["rep"]))
    return keys


async def run(args) -> None:
    check_harness(args.approve_harness)
    llm.client = llm.client.with_options(max_retries=0)  # retries happen here, visibly, with jitter
    cases = load_cases()
    if args.ids:
        wanted = set(args.ids.split(","))
        cases = [c for c in cases if c["id"] in wanted]
    if args.limit:
        cases = cases[: args.limit]

    vdir = FLOW_DIR / args.variant
    (vdir / "traces").mkdir(parents=True, exist_ok=True)
    meta_path = vdir / "meta.json"
    if meta_path.exists() and json.loads(meta_path.read_text(encoding="utf-8"))["model"] != args.model:
        sys.exit(f"{vdir} already holds results for a different model. Use another --variant.")
    meta_path.write_text(json.dumps({"model": args.model, "effort": llm.PLAN_EFFORT, "harness": harness_sha()}, indent=2), encoding="utf-8")

    results_path, errors_path = vdir / "results.jsonl", vdir / "errors.jsonl"
    skip = done_keys(results_path)
    todo = [(c, r) for c in cases for r in range(args.reps) if (c["id"], r) not in skip]
    print(f"{args.variant} ({args.model}): {len(todo)} calls to run, {len(skip)} already done")

    sem = asyncio.Semaphore(args.concurrency)
    lock = asyncio.Lock()
    started = time.perf_counter()

    async def worker(case, rep):
        async with sem:
            kind, res = await run_one(case, rep, args.model, args.timeout_s)
        async with lock:
            if kind == "error":
                with errors_path.open("a", encoding="utf-8") as f:
                    f.write(json.dumps({"prompt_id": case["id"], "rep": rep, **res}) + "\n")
                print(f"  ERROR {case['id']} rep{rep}: {res['failure']} {res['detail']}")
                return
            out, response = res["out"], res["response"]
            g = grade(case, out, refused=res["refused"])
            trace_path = vdir / "traces" / f"{case['id']}_rep{rep}.json"
            trace_path.write_text(json.dumps(trace_for(case, out, res.get("note", "")), indent=2, ensure_ascii=False), encoding="utf-8")
            row = {
                "prompt_id": case["id"],
                "prompt": case["transcript"],
                "tags": case["tags"],
                "rep": rep,
                "model": response.model if response is not None else args.model,
                "usage": usage_dict(response) if response is not None else None,
                "stop_reason": res["stop_reason"],
                "status": res["status"],
                "grade": g,
                "latency_s": res["latency_s"],
                "attempts": res["attempts"],
                "meta": {
                    "got": [{"tool": c["tool"], "args": {k: v for k, v in c["args"].items() if v is not None}} for c in out["tool_calls"]] if out else None,
                    "listen_again": out["listen_again"] if out else None,
                    "reply": out["reply"] if out else None,
                    "problems": out["problems"] if out else None,
                    "note": res.get("note"),
                },
            }
            with results_path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            mark = "ok " if g["all_correct"] else "XX "
            print(f"  {mark}{case['id']} rep{rep}  {res['latency_s']:.1f}s")

    await asyncio.gather(*(worker(c, r) for c, r in todo))
    print(f"Done in {time.perf_counter() - started:.0f}s. Summarize with evals/plan_tools/summarize.py")


def self_test() -> None:
    """No API calls: the oracle must score 100%, the do-nothing plan must score low, arg rules must reject wrong values."""
    cases = load_cases()
    oracle = [grade(c, oracle_output(c))["all_correct"] for c in cases]
    null = [grade(c, null_output(c))["all_correct"] for c in cases]
    failed = [c["id"] for c, ok in zip(cases, oracle) if not ok]
    print(f"oracle: {sum(oracle)}/{len(cases)} all_correct" + (f"  FAILED: {failed}" if failed else ""))
    print(f"null (always 'no tool, keep listening'): {sum(null)}/{len(cases)} = {sum(null) / len(cases):.0%}  <- floor a model must beat")
    wrong = dict(cases[0])  # collapse_tabs case answered with expand_tabs
    bad = oracle_output(wrong); bad["tool_calls"][0]["tool"] = "expand_tabs"
    assert grade(wrong, bad)["all_correct"] == 0
    yt = next(c for c in cases if c["id"] == "search-02")
    bad = oracle_output(yt); bad["tool_calls"][0]["args"]["site"] = "reddit"
    g = grade(yt, bad)
    assert g["tools_correct"] == 1 and g["args_correct"] == 0 and g["all_correct"] == 0
    assert grade(yt, None)["schema_valid"] == 0
    end = next(c for c in cases if c["id"] == "end-02")
    bad = oracle_output(end); bad["listen_again"] = True
    assert grade(end, bad)["listen_ok"] == 0
    assert not failed, "oracle must pass every case"
    print("grader checks: wrong tool, wrong arg, unparsed output, wrong listen_again -> all fail as expected")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--variant", help="baseline, v1, v2, ...")
    p.add_argument("--model", help="e.g. claude-sonnet-5-5, claude-haiku-5-5")
    p.add_argument("--reps", type=int, default=2)
    p.add_argument("--concurrency", type=int, default=4)
    p.add_argument("--timeout-s", type=float, default=90)
    p.add_argument("--limit", type=int, help="only the first N cases (pilot)")
    p.add_argument("--ids", help="comma-separated case ids")
    p.add_argument("--approve-harness", action="store_true", help="record the current harness as reviewed (yours to pass)")
    p.add_argument("--self-test", action="store_true", help="check the grader with oracle and null outputs; no API calls")
    args = p.parse_args()
    if args.self_test:
        return self_test()
    if not args.variant or not args.model:
        p.error("--variant and --model are required")
    if args.variant != "baseline" and not (args.variant.startswith("v") and args.variant[1:].isdigit()):
        p.error("--variant must be 'baseline' or v1, v2, ...")
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
