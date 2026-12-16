"""Generate the build-specific origin and permission set."""

import os
from ipaddress import IPv4Address
from pathlib import Path

workspace = os.environ["WORKSPACE"]
if workspace not in ("0", "1"):
    raise SystemExit("Use WORKSPACE=0 or 1")
target = Path("build/origin.h")
if os.environ.get("T3_HOST", "").strip():
    # Developer build: this one T3 address, baked in.
    host = IPv4Address(os.environ["T3_HOST"].strip())
    port = int(os.environ.get("T3_PORT") or 0)
    if not 0 < port <= 65535:
        raise SystemExit("Use a valid T3_PORT")
    header = f'constexpr auto bakedServer = "{host}";\nconstexpr int bakedPort = {port};\n'
else:
    # Store build: no address inside. The app reads server.txt at start.
    header = "#define T3_PORTABLE 1\n"
if workspace == "1":
    header += "#define T3_WORKSPACE 1\n"
if not target.exists() or target.read_text() != header:
    target.write_text(header)
