"""Generate the build-specific origin and permission set."""

import os
from ipaddress import IPv4Address
from pathlib import Path

host = IPv4Address(os.environ["T3_HOST"])
port = int(os.environ["T3_PORT"])
workspace = os.environ["WORKSPACE"]
if not 0 < port <= 65535 or workspace not in ("0", "1"):
    raise SystemExit("Use a valid T3_PORT and WORKSPACE=0 or 1")
target = Path("build/origin.h")
header = f'constexpr auto server = "{host}";\nconstexpr int port = {port};\n'
if workspace == "1":
    header += "#define T3_WORKSPACE 1\n"
if not target.exists() or target.read_text() != header:
    target.write_text(header)
