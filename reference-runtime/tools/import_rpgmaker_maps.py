"""Reference author validation only; this host does not build a Defold game."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from reactor_media import sources


def request(method, params):
    reply = subprocess.run([
        os.environ.get("IRONMOON_LUA_EXECUTABLE", "luajit"),
        str(ROOT.parent / "tools/backend_cli.lua"), "--game-root", str(ROOT), "--request",
    ], input=json.dumps({"id": 1, "method": method, "params": params}).encode(),
        capture_output=True, timeout=60)
    response = json.loads(reply.stdout)
    if reply.returncode or not response.get("ok"):
        raise ValueError(response.get("error", {}).get("message", reply.stderr.decode("utf-8", "replace")))
    return response["result"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path)
    parser.add_argument("--editor-profile", action="store_true")
    parser.add_argument("--editor-status", action="store_true")
    parser.add_argument("--game-catalog", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.game_catalog:
        result = request("catalog", {})
    else:
        if args.project is None:
            parser.error("--project is required")
        params = {"project": str(args.project.resolve())}
        if args.editor_profile:
            params["media"] = {
                "pictures": [{"name": name, "id": key} for _, name, key in sources(args.project, "pictures")],
                "sounds": [{"name": name, "id": key, "source": file.relative_to(args.project).as_posix()}
                           for category in ("bgm", "bgs", "me", "se")
                           for file, name, key in sources(args.project, category)],
            }
            result = request("profile", params)
            result["capabilities"].update(reference_runtime=True, playtest=False)
        elif args.check or args.editor_status:
            report = request("validate", params)
            result = {**report, "version": 1, "valid": report["ok"], "export": "reference",
                      "error": "" if report["ok"] else json.dumps(report["errors"]),
                      "default_start": None, "author_start": None}
        else:
            parser.error("This reference host validates author data; connect a game to export Defold resources.")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit("Reference author check failed: " + str(error))
