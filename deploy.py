#!/usr/bin/env python3
"""Deploy lucidota-ai-proxy with an AI binding. Never prints secrets."""
import json
import sys
import urllib.request
import urllib.error

sys.path.insert(0, "/opt/hatch/skills/skill-creator/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

API = "https://api.cloudflare.com/client/v4"
ACCOUNT = "243aabef9144fd3b8dd334cb19319e75"
SCRIPT = "lucidota-ai"
ALLOWED = ["api.cloudflare.com"]


def req(method, path, data=None, headers=None):
    r = urllib.request.Request(API + path, data=data, method=method)
    for k, v in (headers or {}).items():
        r.add_header(k, v)
    add_surrogate_to_request(r, "custom.cloudflare", allowed_hosts=ALLOWED)
    with urllib.request.urlopen(r, timeout=120) as resp:
        return read_json_response(resp)


def main():
    src = open("/home/hatch/workspace/workers-ai-proxy/worker.js", "rb").read()
    meta = json.dumps({
        "main_module": "worker.js",
        "compatibility_date": "2026-10-01",
        "bindings": [{"type": "ai", "name": "AI"}],
    }).encode()
    bound = "----cfboundary99"
    parts = [
        b"--" + bound.encode() + b"\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n" + meta + b"\r\n",
        b"--" + bound.encode() + b"\r\nContent-Disposition: form-data; name=\"worker.js\"; filename=\"worker.js\"\r\nContent-Type: application/javascript+module\r\n\r\n" + src + b"\r\n",
        b"--" + bound.encode() + b"--\r\n",
    ]
    body = b"".join(parts)
    out = req("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}",
              data=body, headers={"Content-Type": f"multipart/form-data; boundary={bound}"})
    print("deploy ok:", out.get("success"))
    if not out.get("success"):
        print(json.dumps(out.get("errors", []))[:800])
        sys.exit(1)
    # enable workers.dev subdomain
    out2 = req("POST", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}/subdomain",
               data=json.dumps({"enabled": True}).encode(),
               headers={"Content-Type": "application/json"})
    print("subdomain ok:", out2.get("success"))


if __name__ == "__main__":
    main()
