# Local test server: serves the app and fakes the worker's /ask with a Gemini-style event stream.
# Usage: python -I tools/dev_server.py <app folder> <port>
import http.server, json, pathlib, sys, time
sys.stdout.reconfigure(encoding="utf-8")
root, port = pathlib.Path(sys.argv[1]).resolve(), int(sys.argv[2])
FAKE = ("### מה קורה כאן\nזו תשובת **בדיקה** מהשרת המקומי, לא מ־Gemini.\n\n"
        "### מה לעשות עכשיו\n1. לנשום.\n2. לקרוא את #211.\n\n### מהפודקאסט\n**#211 · שקרים**: בדיקה של קישור לפרק.\n")
class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(root), **k)
    def do_GET(self):
        if self.path.startswith("/config.js"):
            body = b'window.EINATAN_CONFIG = { workerUrl: location.origin };'
            self.send_response(200); self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            return
        super().do_GET()
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or b"{}")
        print("ASK", json.dumps(body, ensure_ascii=False)[:300], flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("X-Episodes", "211,47")
        self.end_headers()
        for i in range(0, len(FAKE), 40):
            event = {"candidates": [{"content": {"parts": [{"text": FAKE[i:i + 40]}]}}]}
            self.wfile.write(("data: " + json.dumps(event, ensure_ascii=False) + "\r\n\r\n").encode("utf-8"))
            self.wfile.flush(); time.sleep(0.05)
        done = {"candidates": [{"content": {"parts": [{"text": ""}]}, "finishReason": "STOP"}]}
        self.wfile.write(("data: " + json.dumps(done) + "\r\n\r\n").encode("utf-8"))
http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
