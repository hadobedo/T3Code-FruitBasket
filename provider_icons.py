"""Add the pinned T3 provider marks to the phone's existing 24px mask atlas."""
import io
import json
from pathlib import Path
import re
import subprocess
import sys
from PIL import Image

root, output = map(Path, sys.argv[1:])
names = json.loads(output.with_suffix('.json').read_text())
atlas = output.read_text().removesuffix('};\n')
mobile = (root / 'apps/mobile/src/components/ProviderIcon.tsx').read_text()
clients = (root / 'packages/client-runtime/src/providerClients.ts').read_text()


def mask(name, box, paths):
    if not paths:
        raise ValueError(name)
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="{box}">'
    svg += ''.join(f'<path fill-rule="evenodd" d="{d}"/>' for d in paths) + '</svg>'
    png = subprocess.check_output(['rsvg-convert'], input=svg.encode())
    return Image.open(io.BytesIO(png)).convert('RGBA').getchannel('A')


for name in ['Codex', 'Claude', 'Cursor', 'Opencode', 'Pi', 'Muse', 'Grok', 'Openrouter', 'Antigravity']:
    if name == 'Antigravity':
        alpha = Image.open(root / 'apps/mobile/assets/antigravity.png').convert('RGBA').getchannel('A')
    elif name in ('Codex', 'Claude'):
        box = '100 100 411 411' if name == 'Codex' else '0 0 256 257'
        path = mobile.split(f'viewBox="{box}"')[1].split('</Svg>')[0]
        alpha = mask(name, box, re.findall(r'\bd="([^"]+)"', path))
    else:
        if name in ('Grok', 'Openrouter'):
            key = 'xaiIcon' if name == 'Grok' else 'openRouterIcon'
            source = clients.split('const ' + key + ':')[1].split('\n};')[0]
        else:
            source = (root / f'packages/provider-{name.lower()}/src/client.ts').read_text()
        box = re.search(r'viewBox: "([^"]+)"', source)[1]
        paths = re.findall(r'\bd: "([^"]+)"', source)
        alpha = mask(name, box, paths[-1:] if name == 'Opencode' else paths)
    pixels = alpha.resize((24, 24), Image.Resampling.LANCZOS).tobytes()
    if min(pixels) == max(pixels):
        raise ValueError('Empty provider icon: ' + name)
    atlas += '{' + ','.join(map(str, pixels)) + '},\n'
    names.append('IconT3' + name)
output.write_text(atlas + '};\n')
output.with_suffix('.json').write_text(json.dumps(names))
