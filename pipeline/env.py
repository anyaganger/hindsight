"""Load KEY=value lines from hindsight/.env into the environment (values already set win).

Put OPENALEX_API_KEY (free, from openalex.org/settings/api) and, if you use a key
rather than `ant auth login`, ANTHROPIC_API_KEY there. The file is never served.
"""
import os
from pathlib import Path

ENV = Path(__file__).resolve().parent.parent / ".env"


def load():
    if not ENV.exists():
        return
    for line in ENV.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def claude_credentials():
    """True when the SDK has something to authenticate with (it makes the final call)."""
    if os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"):
        return True
    cfg = Path(os.environ.get("ANTHROPIC_CONFIG_DIR", Path.home() / ".config" / "anthropic"))
    return (cfg / "credentials").exists()
