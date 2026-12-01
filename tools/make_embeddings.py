# Build emb.bin, the embeddings the worker uses to find the episodes that match a question.
# The embedding model runs on Cloudflare Workers AI (the worker's AI binding), so the vectors come from a
# temporary worker route that embeds lines of embed.txt. Deploy the worker once with this block inserted
# before the "/ask" check, run this script, push emb.bin, bump DATA_VERSION in worker.js, and deploy the
# worker without the block:
#
#   if (request.method === "GET" && url.pathname === "/build-embeddings") {
#     const from = Number(url.searchParams.get("from")) || 0;
#     const to = Math.min(Number(url.searchParams.get("to")) || from + 25, from + 25);
#     const lines = (await siteText(env, "embed.txt")).split("\n").filter(Boolean).slice(from, to);
#     const vectors = await embed(env, lines.map((l) => l.split("\t")[1]));
#     return new Response(JSON.stringify({ embeddings: vectors.map((values) => ({ values })) }),
#       { headers: { "Content-Type": "application/json" } });
#   }
#
# Usage: python -I tools/make_embeddings.py <app folder> <worker url> [raw.npy]
#   raw.npy: cache of the model's vectors (read if it exists, written otherwise), to rerun without the worker.
#
# The model gives 1024 numbers per piece; comparing a question with 2,048 such pieces is too slow for the
# free plan's 10 ms CPU limit, so the pieces are projected on their 256 main directions (PCA without
# centering, which keeps dot products) and the worker projects the question the same way.
#
# emb.bin layout (little endian):
#   uint16 count, uint16 dims, uint16 model dims, uint16 0
#   count x uint16 episode numbers, zero padding to a multiple of 4 bytes
#   dims x model dims float32 projection (row major)
#   count x dims int8 projected vectors (times one global scale, so dot products keep their order)
# An episode has several vectors (its pieces in embed.txt).
import json, pathlib, struct, sys, time, urllib.error, urllib.request
import numpy as np

BATCH = 25   # pieces per request (the route's maximum; keeps the route's JSON small)
DIMS = 256   # kept directions

app, worker = pathlib.Path(sys.argv[1]), sys.argv[2].rstrip("/")
raw_path = pathlib.Path(sys.argv[3]) if len(sys.argv) > 3 else None
lines = [l for l in (app / "embed.txt").read_text(encoding="utf-8").splitlines() if l.strip()]
ids = [int(l.split("\t", 1)[0]) for l in lines]

if raw_path and raw_path.exists():
    raw = np.load(raw_path)
else:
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
    raw = np.asarray(vectors, dtype=np.float64)
    if raw_path:
        np.save(raw_path, raw)
if len(raw) != len(lines):
    sys.exit(f"{len(raw)} vectors for {len(lines)} pieces: rebuild without the raw cache")

units = raw / np.linalg.norm(raw, axis=1, keepdims=True)
_, singular, vt = np.linalg.svd(units, full_matrices=False)
projection = vt[:DIMS].astype(np.float32)                     # DIMS x model dims
projected = units @ projection.T.astype(np.float64)
kept = float((singular[:DIMS] ** 2).sum() / (singular ** 2).sum())
quantized = np.round(projected * (127 / np.abs(projected).max())).astype(np.int8)

head = struct.pack("<HHHH", len(ids), DIMS, raw.shape[1], 0) + struct.pack(f"<{len(ids)}H", *ids)
head += b"\0" * (-len(head) % 4)
(app / "emb.bin").write_bytes(head + projection.astype("<f4").tobytes() + quantized.tobytes())
print(f"emb.bin {(app / 'emb.bin').stat().st_size} bytes, {len(ids)} pieces x {DIMS} (of {raw.shape[1]}), "
      f"{kept:.1%} of the variation kept")
