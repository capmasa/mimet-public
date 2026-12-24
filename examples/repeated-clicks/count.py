"""合成データの答え合わせ。同じ場所を3回以上押したセッションを数える。"""
import json, pathlib, collections
S = json.loads((pathlib.Path(__file__).parent / "events.json").read_text())["sessions"]
hit = collections.defaultdict(list)
for s in S:
    c = collections.Counter((e["section"], e["label"]) for e in s["events"] if e["type"] == "click")
    for k, n in c.items():
        if n >= 3: hit[k].append(s)
conv = lambda xs: sum(any(e["type"] == "conversion" for e in s["events"]) for s in xs)
print("全セッション", len(S), "／申込みに進んだ", conv(S))
for k, xs in hit.items():
    print("くり返し押した場所", k, f"{len(xs)}/{len(S)}（{len(xs)/len(S):.1%}）", "／うち申込みに進んだ", conv(xs))
