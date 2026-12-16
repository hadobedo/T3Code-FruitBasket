"""config.py: with no T3_HOST (the store build) origin.h holds no address at
all and asks for server.txt; T3_HOST/T3_PORT still bake one in; bad values
stop the build."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path

config = Path(__file__).resolve().parent.parent / "src/config.py"


def run(**env):
    with tempfile.TemporaryDirectory(prefix="t3-config-") as work:
        (Path(work) / "build").mkdir()
        clean = {k: v for k, v in os.environ.items() if k not in ("T3_HOST", "T3_PORT", "WORKSPACE")}
        result = subprocess.run([sys.executable, "-B", config], cwd=work, env=clean | env,
                                capture_output=True, text=True)
        out = Path(work) / "build/origin.h"
        return result.returncode, out.read_text() if out.exists() else None


for env in ({"WORKSPACE": "0"}, {"WORKSPACE": "0", "T3_HOST": ""},
            {"WORKSPACE": "0", "T3_HOST": " ", "T3_PORT": "3773"}):
    code, header = run(**env)
    assert code == 0 and header == "#define T3_PORTABLE 1\n", (env, header)
    assert "192.168" not in header and "bakedServer" not in header

code, header = run(WORKSPACE="1")
assert code == 0 and header == "#define T3_PORTABLE 1\n#define T3_WORKSPACE 1\n", header

code, header = run(WORKSPACE="0", T3_HOST="10.1.2.3", T3_PORT="4000")
assert code == 0 and header == 'constexpr auto bakedServer = "10.1.2.3";\nconstexpr int bakedPort = 4000;\n', header

for env in ({"T3_HOST": "10.1.2.3", "T3_PORT": "0"}, {"T3_HOST": "10.1.2.3", "T3_PORT": "70000"},
            {"T3_HOST": "my-pc", "T3_PORT": "3773"}, {"T3_HOST": "10.1.2.3"}):
    code, header = run(WORKSPACE="0", **env)
    assert code != 0 and header is None, env
code, header = run(WORKSPACE="2")
assert code != 0 and header is None

print("No T3_HOST bakes no address (server.txt); T3_HOST still bakes one")
