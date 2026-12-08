#!/usr/bin/env python3
"""Project 1 Web Frontend Bridge.

Serves the visualizer web UI at http://127.0.0.1:8080 and bridges HTTP API requests
from the browser to the Project 1 TCP/JSON rosbridge gateway at 127.0.0.1:9095.
"""

from __future__ import annotations

import argparse
import json
import socket
import subprocess
import sys
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from typing import Any

DEFAULT_WEB_PORT = 8080
DEFAULT_GATEWAY_HOST = "127.0.0.1"
DEFAULT_GATEWAY_PORT = 9095
WEB_ROOT = Path(__file__).resolve().parent / "web"
CURRENT_MAZE = Path(__file__).resolve().parents[1] / "maps" / "current.map"


class RosbridgeBridgeHandler(BaseHTTPRequestHandler):
    gateway_host: str = DEFAULT_GATEWAY_HOST
    gateway_port: int = DEFAULT_GATEWAY_PORT

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output clean
        pass

    def do_GET(self) -> None:
        if self.path in ("/", "/index.html"):
            index_path = WEB_ROOT / "index.html"
            if not index_path.exists():
                self.send_error(404, "index.html not found")
                return
            content = index_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return

        if self.path == "/api/status":
            online = self.check_gateway()
            body = json.dumps({"online": online}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/api/maze":
            self.handle_maze()
            return

        self.send_error(404, "Not Found")

    def do_POST(self) -> None:
        if self.path == "/api/mbot/navigate":
            self.handle_mbot_navigation()
            return

        if self.path == "/api/rosbridge":
            length = int(self.headers.get("Content-Length", 0))
            if length == 0:
                self.send_error(400, "Empty payload")
                return

            req_bytes = self.rfile.read(length)
            try:
                msg = json.loads(req_bytes.decode("utf-8"))
            except Exception as e:
                self.send_error(400, f"Invalid JSON: {e}")
                return

            # Relay to TCP gateway at 127.0.0.1:9095
            resp_data = self.relay_to_gateway(msg)
            body = json.dumps(resp_data).encode("utf-8")

            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        self.send_error(404, "Not Found")

    def handle_maze(self) -> None:
        """Return a compact, display-only rendering of maps/current.map."""
        try:
            values = CURRENT_MAZE.read_text(encoding="utf-8").split()
            if len(values) < 5:
                raise ValueError("map header is missing")
            origin_x, origin_y = float(values[0]), float(values[1])
            width, height = int(values[2]), int(values[3])
            resolution = float(values[4])
            cells = [int(value) for value in values[5:]]
            if width <= 0 or height <= 0 or len(cells) != width * height:
                raise ValueError("map dimensions do not match its cells")
            # One display pixel summarizes a 4x4 source region.  Obstacles win,
            # then known-free cells, then unknown, so narrow walls remain visible.
            scale = max(1, (max(width, height) + 199) // 200)
            display_width = (width + scale - 1) // scale
            display_height = (height + scale - 1) // scale
            display: list[int] = []
            for y in range(0, height, scale):
                for x in range(0, width, scale):
                    block = [cells[row * width + col]
                             for row in range(y, min(y + scale, height))
                             for col in range(x, min(x + scale, width))]
                    display.append(1 if any(value > 0 for value in block) else (-1 if any(value < 0 for value in block) else 0))
            payload = {"result": True, "origin_x": origin_x, "origin_y": origin_y,
                       "resolution": resolution, "width": width, "height": height,
                       "display_width": display_width, "display_height": display_height,
                       "scale": scale, "cells": display}
        except (OSError, ValueError) as error:
            payload = {"result": False, "error": f"Could not load maps/current.map: {error}"}
        body = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_mbot_navigation(self) -> None:
        """Run the local, protocol-specific client so the browser need not access a robot directly."""
        length = int(self.headers.get("Content-Length", 0))
        try:
            request = json.loads(self.rfile.read(length).decode("utf-8"))
            host = request["host"]
            port = int(request["port"])
            if not isinstance(host, str) or not host or not 1 <= port <= 65535:
                raise ValueError("host and port are required")
            executable = Path(__file__).resolve().parents[1] / "build" / "mbot_navigation"
            if not executable.is_file():
                raise ValueError("MBot client is not built; run make mbot_navigation")
            command = [str(executable), "--host", host, "--port", str(port)]
            if request.get("stop"):
                command.append("--stop")
            else:
                if request.get("maze_map"):
                    command += ["--map", str(CURRENT_MAZE)]
                if request.get("escape"):
                    command.append("--escape")
                else:
                    command += ["--goal-x", str(float(request["goal_x"])), "--goal-y", str(float(request["goal_y"]))]
            completed = subprocess.run(command, text=True, capture_output=True, timeout=30, check=False)
            payload = {"result": completed.returncode == 0, "output": completed.stdout.strip(), "error": completed.stderr.strip()}
        except subprocess.TimeoutExpired:
            payload = {"result": False, "error": "MBot Bridge request timed out"}
        except (KeyError, TypeError, ValueError) as error:
            payload = {"result": False, "error": str(error)}
        body = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def check_gateway(self) -> bool:
        try:
            with socket.create_connection((self.gateway_host, self.gateway_port), timeout=0.5):
                return True
        except (OSError, socket.timeout):
            return False

    def relay_to_gateway(self, msg: dict[str, Any]) -> dict[str, Any]:
        try:
            with socket.create_connection((self.gateway_host, self.gateway_port), timeout=3.0) as sock:
                line = json.dumps(msg, separators=(",", ":")).encode("utf-8") + b"\n"
                sock.sendall(line)

                # If calling service, read the service_response line
                if msg.get("op") == "call_service":
                    buf = b""
                    while b"\n" not in buf:
                        chunk = sock.recv(4096)
                        if not chunk:
                            break
                        buf += chunk
                    line_str = buf.split(b"\n")[0].decode("utf-8")
                    return json.loads(line_str)
                else:
                    return {"result": True, "op": "ack"}
        except Exception as e:
            return {"result": False, "error": f"Gateway communication error: {e}"}


def run_server(web_port: int, gw_host: str, gw_port: int) -> None:
    RosbridgeBridgeHandler.gateway_host = gw_host
    RosbridgeBridgeHandler.gateway_port = gw_port
    server = HTTPServer(("127.0.0.1", web_port), RosbridgeBridgeHandler)
    print(f"============================================================")
    print(f"  Project 1 Web Visualizer & Frontend Bridge")
    print(f"  UI: http://127.0.0.1:{web_port}")
    print(f"  Target Gateway: {gw_host}:{gw_port}")
    print(f"============================================================")
    print(f"Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping frontend server.")
        server.server_close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Serve the Project 1 web visualizer.")
    parser.add_argument("--port", default=DEFAULT_WEB_PORT, type=int, help="Web server port (default: 8080)")
    parser.add_argument("--gateway-host", default=DEFAULT_GATEWAY_HOST, help="rosbridge host (default: 127.0.0.1)")
    parser.add_argument("--gateway-port", default=DEFAULT_GATEWAY_PORT, type=int, help="rosbridge port (default: 9095)")
    args = parser.parse_args()

    run_server(args.port, args.gateway_host, args.gateway_port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
