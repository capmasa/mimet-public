"""Count sessions that clicked the same place N or more times. Standard library only; reads one local file."""
import argparse, collections, json

p = argparse.ArgumentParser()
p.add_argument("file")
p.add_argument("--min", type=int, default=3)
a = p.parse_args()

with open(a.file, encoding="utf-8") as f:
    sessions = json.load(f)["sessions"]

converted = lambda s: any(e.get("type") == "conversion" for e in s["events"])
hits = collections.defaultdict(list)
for s in sessions:
    clicks = collections.Counter(
        (e.get("section", ""), e.get("label", "")) for e in s["events"] if e.get("type") == "click"
    )
    for place, n in clicks.items():
        if n >= a.min:
            hits[place].append(s)

total = len(sessions)
print(f"sessions: {total}, converted: {sum(map(converted, sessions))}")
if not hits:
    print(f"no place was clicked {a.min}+ times in one session")
for (section, label), group in sorted(hits.items(), key=lambda x: -len(x[1])):
    print(f"{section} / {label!r}: {len(group)}/{total} sessions ({len(group)/total:.1%}), converted: {sum(map(converted, group))}/{len(group)}")
if total < 30 or any(len(g) < 5 for g in hits.values()):
    print("note: small sample; do not rank causes by these numbers")
