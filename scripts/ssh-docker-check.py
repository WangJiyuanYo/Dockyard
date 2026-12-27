import json
import os
import pathlib
import socketserver
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

paths = []
version = "29.8.1"
container = {
    "Id": "a1b2c3d4e5f6" + "0" * 52,
    "Names": ["/orders-db"],
    "Image": "postgres:16",
    "ImageID": "sha256:" + "5" * 64,
    "Command": "unrelated-data",
    "State": "running",
    "Status": "Up 4 hours (healthy)",
    "Created": 1760000000,
    "Labels": {
        "com.docker.compose.project": "orders",
        "com.docker.compose.service": "database",
        "private": "unrelated-data",
    },
    "Ports": [{"IP": "127.0.0.1", "PrivatePort": 5432, "PublicPort": 15432, "Type": "tcp"}],
    "NetworkSettings": {"Networks": {"orders_default": {}}},
}


class LocalEngine(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, data):
        payload = data.encode() if isinstance(data, str) else json.dumps(data).encode()
        self.send_response(200)
        self.send_header("API-Version", "1.53")
        self.send_header("OSType", "linux")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if self.command == "GET":
            self.wfile.write(payload)

    def do_GET(self):
        path = urlsplit(self.path)
        paths.append(path)
        if path.path.endswith("/_ping"):
            self.respond("OK")
        elif path.path.endswith("/version"):
            self.respond({"Version": version, "ApiVersion": "1.53", "Os": "linux"})
        elif path.path.endswith("/containers/json"):
            self.respond([container])
        else:
            self.send_error(404)

    do_HEAD = do_GET


def check(cli):
    source = pathlib.Path(__file__).resolve().parents[1] / "src-tauri/src/ssh/inventory/collect.sh"
    script = source.read_text(encoding="utf8")
    with tempfile.TemporaryDirectory(prefix="dockyard-docker-", dir="/tmp") as root:
        os.symlink(pathlib.Path(cli).resolve(strict=True), f"{root}/docker")
        address = f"{root}/docker.sock"
        lines = script.splitlines()
        sockets = next(line for line in lines if line.strip().startswith("for candidate in "))
        process_loop = next(line for line in lines if line.strip().startswith("for dir in /proc/"))
        script = script.replace(sockets, f"    for candidate in {address}; do")
        script = script.replace(process_loop, "    for dir in /proc/self; do")
        script = script.replace("PATH=/usr/", f"PATH={root}:/usr/", 1)
        assert f"PATH={root}:" in script
        with socketserver.UnixStreamServer(address, LocalEngine) as engine:
            thread = threading.Thread(target=engine.serve_forever, daemon=True)
            thread.start()
            try:
                result = subprocess.run(["sh", "-s"], input=script, cwd=root, check=True,
                                        capture_output=True, timeout=20, text=True,
                                        env={"DOCKER_CONTEXT": "ignored", "DOCKER_HOST": "tcp://invalid"})
            finally:
                engine.shutdown()
                thread.join()
        assert "unrelated-data" not in result.stdout and not result.stderr
        lines = result.stdout.splitlines()
        assert lines[0] == "DOCKYARD_INVENTORY_V1" and lines[-1] == "END"
        assert f'V\t"{version}"' in lines, lines
        rows = [json.loads(line[2:]) for line in lines if line.startswith("D\t")]
        assert rows == [[container["Id"][:12], "orders-db", "postgres:16", "running", container["Status"],
                         "127.0.0.1:15432->5432/tcp", "orders_default", "orders", "database"]], lines
        assert any(parse_qs(path.query).get("all") in (["1"], ["true"]) for path in paths)
        print("PASS Docker CLI, local Docker Engine fixture, all nine container fields and all=true")


if __name__ == "__main__":
    check(sys.argv[1])
