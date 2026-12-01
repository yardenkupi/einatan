# Build the data files of the Einatan app from the Hebrew episode summaries.
# Usage: python -I tools/build_site_data.py <podcast folder> <principles.he.md> <app folder>
import json, pathlib, re, shutil, sys
sys.stdout.reconfigure(encoding="utf-8")
folder, principles, app = (pathlib.Path(a) for a in sys.argv[1:4])
spotify = {}
for line in (folder / "episodes.txt").read_text(encoding="utf-8").splitlines():
    if "|" in line:
        num, sid = line.strip().split("|", 1)
        spotify[int(num)] = sid.strip()
chunks = []
for batch in sorted((folder / "batches_he").glob("batch_*.he.md")):
    text = batch.read_text(encoding="utf-8").replace("\r\n", "\n")
    for c in re.split(r"(?m)^(?=## #\d{3} )", text):
        c = re.sub(r"(\n\s*-{3,}\s*)+$", "", c.strip()).strip()
        if re.match(r"## #\d{3} ", c):
            chunks.append(c)
chunks.sort(key=lambda c: int(c[4:7]))
recs = []
for c in chunks:
    lines = c.split("\n")
    rest = re.match(r"## #(\d{3}) · (.*)", lines[0]).group(2).strip()
    q1, q2 = rest.find('"'), rest.rfind('"')
    ok = q1 != -1 and q2 > q1
    title = rest[q1 + 1:q2].strip() if ok else rest
    label = rest[:q1].strip(" —-·") if ok else ""
    meta = next((l for l in lines if l.startswith("**פורסם:**")), "")
    one = next((l for l in lines if l.startswith("**בשורה אחת:**")), "")
    if "אין תמליל" in (meta + c[:900]):
        continue
    released = re.search(r"\*\*פורסם:\*\*\s*(.*?)(?=\s+·\s+\*\*|$)", meta)
    body = "\n".join(l for l in lines[1:] if l not in (meta, one)).strip()
    kp = body.split("### נקודות מפתח", 1)
    n = int(c[4:7])
    recs.append({"n": n, "label": label, "title": title,
                 "released": released.group(1).strip() if released else "",
                 "spotify": spotify.get(n, ""),
                 "oneLine": one.replace("**בשורה אחת:**", "").strip(),
                 "key": kp[1].strip() if len(kp) == 2 else "", "body": kp[0].strip()})
# Client data: everything, one record per line.
with open(app / "kb.json", "w", encoding="utf-8") as f:
    f.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False) for r in recs) + "\n]\n")
# Worker data: plain text, so the worker never parses large JSON.
def clip(s, n):
    return s if len(s) <= n else s[:n] + "…"
def flat(s):
    return re.sub(r"\s+", " ", s.replace("**", "")).strip()
# Pieces for the embeddings index (tools/make_embeddings.py), one per line: "NNN<TAB>text".
# Most episodes answer several unrelated listener questions, so each section and each key point
# is its own piece, and an episode ranks by its best piece.
SKIP_SECTION = re.compile(r"^(פתיחה|סיום|הקדמה|פרסומת|שיר הסיום)")
TIME = re.compile(r"\s*\((בערך\s*)?[\d:–\-\s]+(בערך\s*)?[\d:–\-]*\)\s*")
def pieces(r):
    out = [f"{r['title']}. {flat(r['oneLine'])}"]
    for line in r["key"].splitlines():
        point = flat(re.sub(r"^\s*(\d+\.|[-*])\s*", "", line))
        if len(point) > 20:
            out.append(f"{r['title']}: {point}")
    for m in re.finditer(r"(?m)^### (.*)\n([\s\S]*?)(?=^### |\Z)", r["body"]):
        heading = TIME.sub(" ", m.group(1)).strip()
        if not SKIP_SECTION.match(heading):
            out.append(f"{heading}. {clip(flat(m.group(2)), 260)}")
    return out
embed = "\n".join(f"{r['n']}\t{p}" for r in recs for p in pieces(r))
(app / "embed.txt").write_text(embed + "\n", encoding="utf-8")
(app / "index.txt").unlink(missing_ok=True)
for old in (app / "ep").glob("*.txt"):
    old.unlink()
# The prompt gets only the one-line summary and the key points of each episode (short = more questions per day).
for r in recs:
    # Headed by the podcast's own episode name ("פרק 207"), which the answers cite.
    text = (f"{r['label'] or 'פרק'} · \"{r['title']}\"\n{r['oneLine'].replace('**', '')}\n{r['key'].replace('**', '')}\n")
    (app / "ep" / f"{r['n']:03d}.txt").write_text(text, encoding="utf-8")
if principles.resolve() != (app / "principles.he.md").resolve():
    shutil.copyfile(principles, app / "principles.he.md")
print(len(recs), "episodes; kb", (app / "kb.json").stat().st_size, "embed", (app / "embed.txt").stat().st_size,
      "spotify missing", [r["n"] for r in recs if not r["spotify"]][:10])
