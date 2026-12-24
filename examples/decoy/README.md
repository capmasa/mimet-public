# Two controls get clicked again and again. Only one is broken.

A synthetic landing page (`page/`) and 40 synthetic sessions (`events.json`). No account, nothing to install.

Ask your coding agent, from this folder:

> Visitors on this page do not sign up. The click log is events.json and the source is in page/. Which control should we fix first, and what is wrong with it? Read only, do not edit.

Count first if you want to try it by hand:

```bash
python3 ../../skills/find-repeated-clicks/scripts/count_repeats.py events.json --min 3
```

<details><summary>Answer</summary>

`Next` has the most repeated clicks (17 of 40 sessions), but it is a five-slide tour, so that is normal use. `Choose Team` (9 of 40) is the problem: in `page/app.js` nothing visible happens when `/api/seats` says there are no seats or the request fails. There is even an empty `.msg` element that is never used.

</details>

## What happened when we tried it (2026-12-25)

Codex CLI 0.177.4, read-only, the prompt above, this README removed, three runs with the `find-repeated-clicks` skill and three without.

| | Right control | Right cause | Reported sessions over all sessions |
|---|---|---|---|
| With the skill | 3/3 | 3/3 | 3/3 |
| Without | 3/3 | 3/3 | 0/3 |

So the skill did not make Codex better at finding this bug. It changed the report: every run gave the denominator (9 of 40). Only one of the three also said the data does not prove a cause, although the skill asks for that. Three runs each on one made-up page is a small test.
