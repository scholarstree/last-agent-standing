#!/usr/bin/env python3
"""Fake `claude` binary for provider tests. Behaviour is chosen by env FAKE_MODE.

ok           JSON with structured_output (FAKE_ECHO=1 copies stdin into think)
result_text  no structured_output; result is the reply JSON in ```json fences
sleep        sleep 10 seconds, then ok
short_sleep  sleep 0.5 seconds, then ok
fail_then_ok first call (per FAKE_COUNTER file) exits 1; later calls ok
error_flag   is_error true, exit 0
garbage      prints "not json"
"""
import json
import os
import sys
import time

REPLY = {"think": "t", "action": {"type": "stand"}, "comm": {"type": "none"}}


def ok_output(reply):
    return {
        "type": "result",
        "is_error": False,
        "result": "",
        "structured_output": reply,
        "usage": {"input_tokens": 5, "output_tokens": 3},
        "total_cost_usd": 0.001,
    }


def bump_counter(path):
    n = 0
    if os.path.exists(path):
        with open(path) as f:
            n = int(f.read().strip() or 0)
    with open(path, "w") as f:
        f.write(str(n + 1))
    return n  # 0 on the first call


def main():
    mode = os.environ.get("FAKE_MODE", "ok")
    stdin_text = sys.stdin.read()
    reply = dict(REPLY)
    if os.environ.get("FAKE_ECHO") == "1":
        reply["think"] = stdin_text

    if mode == "sleep":
        time.sleep(10)
        mode = "ok"
    elif mode == "short_sleep":
        time.sleep(0.5)
        mode = "ok"

    if mode == "ok":
        print(json.dumps(ok_output(reply)))
    elif mode == "result_text":
        out = {
            "type": "result",
            "is_error": False,
            "result": "```json\n" + json.dumps(reply) + "\n```",
            "usage": {"input_tokens": 5, "output_tokens": 3},
            "total_cost_usd": 0.002,
        }
        print(json.dumps(out))
    elif mode == "fail_then_ok":
        if bump_counter(os.environ["FAKE_COUNTER"]) == 0:
            sys.stderr.write("transient failure\n")
            sys.exit(1)
        print(json.dumps(ok_output(reply)))
    elif mode == "error_flag":
        out = ok_output(reply)
        out["is_error"] = True
        out["result"] = "API Error: overloaded"
        print(json.dumps(out))
    elif mode == "garbage":
        print("not json")
    else:
        sys.stderr.write(f"unknown FAKE_MODE {mode}\n")
        sys.exit(2)


if __name__ == "__main__":
    main()
