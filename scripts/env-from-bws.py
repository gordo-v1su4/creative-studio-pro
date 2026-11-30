"""Write secrets handed over by proxmox-home's agent-secrets helper into this project's .env.local.

Run from the creative-studio-pro folder, one line (values never print):

  node ~/Documents/Github/proxmox-home/shared/bin/agent-secrets.mjs run --secret=KIMI_API_KEY --secret=KIMI_API_BASE -- python3 scripts/env-from-bws.py KIMI_API_KEY KIMI_API_BASE

Each NAME given must be in the environment (the helper puts it there). An existing NAME= line is replaced;
a missing one is added. A NAME with no value stops the run and writes nothing.

When BWS keeps a value under another name, write APP_NAME=BWS_NAME (see the vault note
04-Projects/Creative Studio Pro/README.md, "Additional origin mappings"):

  node ~/Documents/Github/proxmox-home/shared/bin/agent-secrets.mjs run --secret=KIMI_API_KEY --secret=CREATIVE_STUDIO_PRO_KIMI_API_BASE --secret=CREATIVE_STUDIO_PRO_KIMI_MODEL -- python3 scripts/env-from-bws.py KIMI_API_KEY KIMI_API_BASE=CREATIVE_STUDIO_PRO_KIMI_API_BASE KIMI_MODEL=CREATIVE_STUDIO_PRO_KIMI_MODEL
"""
import os
import re
import sys
from pathlib import Path

pairs = [arg.split("=", 1) if "=" in arg else [arg, arg] for arg in sys.argv[1:]]
if not pairs:
    sys.exit("usage: python3 scripts/env-from-bws.py NAME|APP_NAME=BWS_NAME ...")
missing = [source for _, source in pairs if not os.environ.get(source)]
if missing:
    sys.exit(f"not handed over by BWS (nothing written): {', '.join(missing)}")

path = Path(__file__).resolve().parent.parent / ".env.local"
text = path.read_text() if path.exists() else ""
names = [name for name, _ in pairs]
for name, source in pairs:
    line = f"{name}={os.environ[source]}"
    pattern = re.compile(rf"^{re.escape(name)}=.*$", re.M)
    text = pattern.sub(lambda _: line, text) if pattern.search(text) else text.rstrip("\n") + f"\n{line}\n"
path.write_text(text)
print(f"saved to {path}: {', '.join(names)}")
