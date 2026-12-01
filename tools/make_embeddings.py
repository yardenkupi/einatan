# Build emb.bin, the embeddings the worker uses to find the episodes that match a question.
# The embedding model runs on Cloudflare Workers AI (the worker's AI binding), so the vectors come from a
# temporary worker route that embeds lines of embed.txt. Deploy the worker once with this block inserted
# before the "/ask" check, run this script, push emb.bin, bump DATA_VERSION in worker.js, and deploy the
# worker without the block:
#
#   if (request.method === "GET" && url.pathname === "/build-embeddings") {
#     const from = Number(url.searchParams.get("from")) || 0;
#     const to = Math.min(Number(url.searchParams.get("to")) || from + 50, from + 50);
#     const lines = (await siteText(env, "embed.txt")).split("\n").filter(Boolean).slice(from, to);
#     const vectors = await embed(env, lines.map((l) => DOC_PROMPT + l.split("\t")[1]));
#     return new Response(JSON.stringify({ embeddings: vectors.map((values) => ({ values })) }),
#       { headers: { "Content-Type": "application/json" } });
#   }
#
# Usage: python -I tools/make_embeddings.py <app folder> <worker url>
#
# emb.bin layout (little endian): uint16 count, uint16 dims, count x uint16 episode numbers,
# count x dims int8 vectors (unit vectors times one global scale, so dot products keep their order).
# An episode has several vectors (its pieces in embed.txt).
import json, math, pathlib, struct, sys, time, urllib.error, urllib.request

app, worker = pathlib.Path(sys.argv[1]), sys.argv[2].rstrip("/")
BATCH = int(sys.argv[3]) if len(sys.argv) > 3 else 50  # pieces per request (at most the route's maximum)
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
            if attempt == 3:
                raise
            time.sleep(30)
    got = [e["values"] for e in data["embeddings"]]
    if len(got) != min(BATCH, len(lines) - start):
        sys.exit(f"batch {start}: expected {min(BATCH, len(lines) - start)} vectors, got {len(got)}")
    vectors += got
    if len(vectors) % 500 < BATCH or len(vectors) == len(lines):
        print(f"{len(vectors)}/{len(lines)} dims {len(got[0])}", flush=True)

dims = len(vectors[0])
units = []
for v in vectors:
    norm = math.sqrt(sum(x * x for x in v)) or 1.0
    units.append([x / norm for x in v])
scale = 127 / max(abs(x) for v in units for x in v)
body = bytes((round(x * scale) & 0xFF) for v in units for x in v)
(app / "emb.bin").write_bytes(struct.pack("<HH", len(ids), dims) + struct.pack(f"<{len(ids)}H", *ids) + body)
print("emb.bin", (app / "emb.bin").stat().st_size, "bytes,", len(ids), "pieces x", dims)
