# Experiments

One file per question. Each runs the frozen baseline (`config/baseline-v4.yaml`, no think field) with one or a few dials changed per
arm, every arm on the same seeds, and writes `runs/exp-<name>-<time>/report.md`. A line is added to `LOG.md`.

    las experiment experiments/speech-rule.yaml                 # Haiku: runs straight away
    las experiment experiments/x.yaml --players scripted:random # dry run, no model calls
    las experiment experiments/x.yaml --allow-paid              # Sonnet / OpenRouter arms: only after the user agrees

Seeds: start with one seed to screen a dial; use 3-5 for anything that looks interesting or will be reported.
An arm's keys are dotted config paths (`rules.say_on_red: false`); `model: <id>` swaps every player's model.
