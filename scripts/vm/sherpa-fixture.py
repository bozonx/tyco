"""Loopback-only Sherpa streaming fixture. Respond after real nonzero audio."""

import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import math
import struct
import sys
import wave
from pathlib import Path

PORT = 16006
TRANSCRIPT = "Native audio fixture received"


class Session(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        key = self.headers.get("Sec-WebSocket-Key")
        if not key or self.headers.get("Upgrade", "").lower() != "websocket":
            self.send_error(400, "Expected a WebSocket upgrade")
            return
        accept = hashlib.sha1(
            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
        ).digest()
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", base64.b64encode(accept).decode())
        self.end_headers()
        self.close_connection = True
        nonzero = 0
        while header := self.rfile.read(2):
            opcode, length = header[0] & 15, header[1] & 127
            if length == 126:
                length, = struct.unpack("!H", self.rfile.read(2))
            elif length == 127:
                length, = struct.unpack("!Q", self.rfile.read(8))
            if not header[1] & 128 or length > 1024 * 1024:
                return
            mask = self.rfile.read(4)
            payload = bytes(byte ^ mask[index % 4] for index, byte in enumerate(self.rfile.read(length)))
            if opcode == 8:
                return
            if opcode == 9:
                self.send_frame(payload, opcode=10)
            elif opcode == 2:
                count = sum(abs(sample) > 0.001 for sample, in struct.iter_unpack("<f", payload))
                if count and not nonzero:
                    self.send_frame(json.dumps({"text": TRANSCRIPT, "is_final": True}).encode())
                nonzero += count
            elif opcode == 1 and payload == b"Done":
                pending = state.with_suffix(".tmp")
                pending.write_text(json.dumps({"nonzeroSamples": nonzero, "finished": True}))
                pending.replace(state)
                self.send_frame(b"Done!")

    def send_frame(self, payload, opcode=1):
        self.wfile.write(bytes([128 | opcode, len(payload)]) + payload)
        self.wfile.flush()


def write_tone(path):
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        stream.writeframes(b"".join(
            struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * n / 16000)))
            for n in range(16000 * 12)
        ))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--tone":
        write_tone(Path(sys.argv[2]))
        sys.exit(0)
    state = Path(sys.argv[1])
    with HTTPServer(("127.0.0.1", PORT), Session) as server:
        print(f"Listening on loopback port {PORT}", flush=True)
        server.serve_forever()
