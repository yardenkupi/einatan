# Build emb.bin, the episode embeddings the worker uses to find the episodes that match a question.
# The Gemini key lives only in the worker, so the embeddings come from a temporary worker route
# (GET /build-embeddings?from=&to=, see the deploy notes in the README) that embeds lines of embed.txt.
# Usage: python -I tools/make_embeddings.py <app folder> <worker url>
#
# emb.bin layout (little endian): uint16 count, uint16 dims, count x uint16 episode numbers,
# count x dims int8 vectors (unit vectors times one global scale, so dot products keep their order).
# An episode has several vectors (its pieces in embed.txt).
import json, math, pathlib, struct, sys, time, urllib.error, urllib.request

BATCH = 100     # pieces per request (the route's maximum); the free embedding quota is 30K tokens per minute
PAUSE = 25      # seconds between requests

app, worker = pathlib.Path(sys.argv[1]), sys.argv[2].rstrip("/")
lines = [l for l in (app / "embed.txt").read_text(encoding="utf-8").splitlines() if l.strip()]
ids = [int(l.split("\t", 1)[0]) for l in lines]
vectors = []
for start in range(0, len(lines), BATCH):
    for attempt in range(4):
        try:
            # Cloudflare refuses Python's default User-Agent (error 1010).
            req = urllib.request.Request(f"{worker}/build-embeddings?from={start}&to={start + BATCH}",
                                         headers={"User-Agent": "einatan-tools/1.0"})
            with urllib.request.urlopen(req, timeout=120) as res:
                data = json.load(res)
            break
        except urllib.error.HTTPError as err:
            print("batch", start, "HTTP", err.code, err.read()[:300], flush=True)
            if err.code != 429 or attempt == 3:
                raise
            time.sleep(PAUSE)
    got = [e["values"] for e in data["embeddings"]]
    if len(got) != min(BATCH, len(lines) - start):
        sys.exit(f"batch {start}: expected {min(BATCH, len(lines) - start)} vectors, got {len(got)}")
    vectors += got
    print(f"{len(vectors)}/{len(lines)} dims {len(got[0])}", flush=True)
    if len(vectors) < len(lines):
        time.sleep(PAUSE)

dims = len(vectors[0])
units = []
for v in vectors:
    norm = math.sqrt(sum(x * x for x in v)) or 1.0
    units.append([x / norm for x in v])
scale = 127 / max(abs(x) for v in units for x in v)
body = bytes((round(x * scale) & 0xFF) for v in units for x in v)
(app / "emb.bin").write_bytes(struct.pack("<HH", len(ids), dims) + struct.pack(f"<{len(ids)}H", *ids) + body)
print("emb.bin", (app / "emb.bin").stat().st_size, "bytes,", len(ids), "episodes x", dims)
