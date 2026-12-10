"""Minimal Python client for leanbrowse's HTTP API (standard library only).

Start the server:   npx leanbrowse --port 8931
Then:

    from leanbrowse_client import LeanBrowse
    with LeanBrowse("http://127.0.0.1:8931") as b:
        print(b.navigate(url="https://pypi.org/project/requests/"))
        print(b.read(section="Installation"))
        print(b.click(id="e16"))

Every leanbrowse tool is available as a method; keyword arguments are the
tool's arguments. Each call returns the text the model would see; the token
count of the last call is in `b.last_tokens`.
"""
import json
import urllib.request


class LeanBrowseError(RuntimeError):
    pass


class LeanBrowse:
    def __init__(self, base_url="http://127.0.0.1:8931", api_key=None, timeout=180):
        self.base = base_url.rstrip("/")
        self.headers = {"content-type": "application/json"}
        if api_key:
            self.headers["authorization"] = f"Bearer {api_key}"
        self.timeout = timeout
        self.last_tokens = 0
        self.id = self._req("POST", "/api/sessions")["id"]

    def _req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            raise LeanBrowseError(f"{e.code}: {e.read().decode(errors='replace')}") from None

    def call(self, tool, **args):
        r = self._req("POST", f"/api/sessions/{self.id}/{tool}", args)
        self.last_tokens = r.get("tokens", 0)
        if r.get("isError"):
            raise LeanBrowseError(r.get("text", "error"))
        return r.get("text", "")

    def __getattr__(self, tool):
        if tool.startswith("_"):
            raise AttributeError(tool)
        return lambda **args: self.call(tool, **args)

    def close(self):
        try:
            self._req("DELETE", f"/api/sessions/{self.id}")
        except LeanBrowseError:
            pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
