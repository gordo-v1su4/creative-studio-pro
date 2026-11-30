"""Write secrets handed over by proxmox-home's agent-secrets helper into this project's .env.local.

Run from the creative-studio-pro folder, one line (values never print):

  node ~/Documents/Github/proxmox-home/shared/bin/agent-secrets.mjs run --secret=KIMI_API_KEY --secret=KIMI_API_BASE -- python3 scripts/env-from-bws.py KIMI_API_KEY KIMI_API_BASE

Each NAME given must be in the environment (the helper puts it there). An existing NAME= line is replaced;
a missing one is added. A NAME with no value stops the run and writes nothing.
"""
import os
import re
import sys
from pathlib import Path

names = sys.argv[1:]
if not names:
    sys.exit("usage: python3 scripts/env-from-bws.py NAME [NAME ...]")
missing = [name for name in names if not os.environ.get(name)]
if missing:
    sys.exit(f"not handed over by BWS (nothing written): {', '.join(missing)}")

path = Path(__file__).resolve().parent.parent / ".env.local"
text = path.read_text() if path.exists() else ""
for name in names:
    line = f"{name}={os.environ[name]}"
    pattern = re.compile(rf"^{re.escape(name)}=.*$", re.M)
    text = pattern.sub(lambda _: line, text) if pattern.search(text) else text.rstrip("\n") + f"\n{line}\n"
path.write_text(text)
print(f"saved to {path}: {', '.join(names)}")
