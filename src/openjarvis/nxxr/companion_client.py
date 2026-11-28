"""Drive Nour's animated monkey from any Python script.

    from openjarvis.nxxr.companion_client import Nour
    nour = Nour()                      # http://127.0.0.1:8000 by default
    nour.state("dancing")
    nour.say("Salut ! I'm connected to Python now.")
    print(nour.ask("What's the capital of Niger?"))   # the monkey says the answer too

Uses only the standard library. Set OPENJARVIS_API_KEY if your server has an API key.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any, Dict, Optional


class Nour:
    def __init__(
        self,
        url: str = "http://127.0.0.1:8000",
        api_key: Optional[str] = None,
        timeout: float = 120.0,
    ) -> None:
        self.url = url.rstrip("/")
        self.api_key = (
            api_key if api_key is not None else os.environ.get("OPENJARVIS_API_KEY", "")
        )
        self.timeout = timeout

    def _call(
        self, method: str, path: str, body: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.url + "/v1/nxxr/companion" + path, data=data, method=method
        )
        req.add_header("Content-Type", "application/json")
        if self.api_key:
            req.add_header("Authorization", f"Bearer {self.api_key}")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read().decode() or "{}")
        except urllib.error.HTTPError as e:
            raise RuntimeError(
                f"Nour server said {e.code}: {e.read().decode(errors='replace')}"
            ) from e
        except urllib.error.URLError as e:
            raise RuntimeError(
                f"Can't reach Nour's server at {self.url} (is `jarvis serve` running?)"
            ) from e

    def status(self) -> Dict[str, Any]:
        return self._call("GET", "/status")

    def state(self, state: str, say: Optional[str] = None) -> Dict[str, Any]:
        return self._call(
            "POST", "/state", {"state": state, **({"say": say} if say else {})}
        )

    def say(self, text: str) -> Dict[str, Any]:
        return self._call("POST", "/say", {"text": text})

    def ask(self, text: str) -> str:
        return self._call("POST", "/ask", {"text": text}).get("reply", "")


if __name__ == "__main__":  # python -m openjarvis.nxxr.companion_client "Hello Nour"
    import sys

    n = Nour()
    print(n.status())
    if len(sys.argv) > 1:
        print(n.ask(" ".join(sys.argv[1:])))
