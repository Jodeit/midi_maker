"""Compare two note CSVs (start,end,pitch,velocity): onset F1 within 50 ms, offsets and velocity agreement."""
import csv, sys
def load(p):
    return [(float(r["start"]), float(r["end"]), int(r["pitch"]), int(r["velocity"])) for r in csv.DictReader(open(p))]
a, b = load(sys.argv[1]), load(sys.argv[2])
used, match = set(), []
for n in a:
    best = None
    for j, m in enumerate(b):
        if j in used or m[2] != n[2] or abs(m[0] - n[0]) > 0.05: continue
        if best is None or abs(m[0] - n[0]) < abs(b[best][0] - n[0]): best = j
    if best is not None: used.add(best); match.append((n, b[best]))
p = len(match) / max(len(b), 1); r = len(match) / max(len(a), 1)
f1 = 2 * p * r / max(p + r, 1e-9)
exact = sum(1 for x, y in match if abs(x[0] - y[0]) < 1e-3 and abs(x[1] - y[1]) < 1e-3 and x[3] == y[3])
print(f"reference {len(a)}  test {len(b)}  matched {len(match)}  onset F1 {f1:.4f}  identical (1 ms, same velocity) {exact}")
if match:
    print(f"max onset diff {max(abs(x[0]-y[0]) for x,y in match)*1000:.2f} ms, max offset diff {max(abs(x[1]-y[1]) for x,y in match)*1000:.2f} ms, "
          f"max velocity diff {max(abs(x[3]-y[3]) for x,y in match)}")
