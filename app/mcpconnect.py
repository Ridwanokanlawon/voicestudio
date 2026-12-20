"""Connect Claude Desktop to Voice Studio with one click.

Claude Desktop reads its MCP servers from claude_desktop_config.json. This
module adds (or removes) one entry, "voicestudio", that starts
tools\\voicestudio_mcp.py with this copy's own Python. Every other entry in the
file is kept as it is, the old file is backed up first, and the new file is
written in one step so a crash cannot leave half a file behind.
"""
import json
import os
import sys
import time
from pathlib import Path

from .paths import DATA, ROOT, version

NAME = "voicestudio"


class McpError(Exception):
    pass


def _windows_config_path(local: str, roaming: str) -> Path:
    """Store (MSIX) installs of Claude keep their settings in a sandboxed folder;
    a normal install uses %APPDATA%. Use the sandboxed one when it is there."""
    packages = Path(local) / "Packages"
    if packages.is_dir():
        for pkg in sorted(packages.glob("Claude*")):
            folder = pkg / "LocalCache" / "Roaming" / "Claude"
            if (folder / "claude_desktop_config.json").exists():
                return folder / "claude_desktop_config.json"
        for pkg in sorted(packages.glob("Claude*")):      # installed, but no settings file yet
            return pkg / "LocalCache" / "Roaming" / "Claude" / "claude_desktop_config.json"
    return Path(roaming) / "Claude" / "claude_desktop_config.json"


def config_path() -> Path:
    if os.name == "nt":
        local = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        roaming = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return _windows_config_path(local, roaming)
    return Path.home() / ".config" / "Claude" / "claude_desktop_config.json"


def _script() -> Path:
    return ROOT / "tools" / "voicestudio_mcp.py"


def _python() -> Path:
    rt = ROOT / "runtime" / "Scripts" / "python.exe"
    return rt if rt.exists() else Path(sys.executable)


def server_entry() -> dict:
    """The entry this copy of Voice Studio should have in Claude's config."""
    return {"command": str(_python()), "args": ["-I", str(_script())]}


def _read(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8") or "{}")
    except (OSError, json.JSONDecodeError) as e:
        # Never overwrite a file we cannot read: it may hold the user's other servers.
        raise McpError(f"Claude's settings file could not be read ({e}). Fix or move it, then try again.")
    if not isinstance(data, dict):
        raise McpError("Claude's settings file does not have the expected shape. Fix or move it, then try again.")
    return data


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        stamp = time.strftime("%Y%m%d-%H%M%S")
        path.replace(path.with_name(f"claude_desktop_config.backup-{stamp}.json"))
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def status() -> dict:
    path = config_path()
    base = {"config": str(path), "script": str(_script()), "script_found": _script().exists()}
    try:
        servers = _read(path).get("mcpServers") or {}
    except McpError as e:
        return base | {"exists": True, "connected": False, "readable": False, "error": str(e)}
    entry = servers.get(NAME)
    if not entry:
        return base | {"exists": path.exists(), "connected": False, "readable": True}
    current = entry == server_entry()
    return base | {"exists": True, "connected": current, "readable": True,
                   "needs_update": not current}


def connect() -> dict:
    if not _script().exists():
        raise McpError("The Voice Studio MCP file is missing from this copy. Update Voice Studio first.")
    path = config_path()
    data = _read(path)
    data.setdefault("mcpServers", {})
    if not isinstance(data["mcpServers"], dict):
        raise McpError("Claude's settings file has an unexpected mcpServers entry. Fix it, then try again.")
    data["mcpServers"][NAME] = server_entry()
    _write(path, data)
    return status() | {"message": "Connected. Restart Claude Desktop to start using Voice Studio."}


def extension_path() -> Path:
    return ROOT / "tools" / "voicestudio.mcpb"


def open_extension() -> dict:
    """Open the bundled Claude extension. Claude Desktop installs it after the user confirms."""
    path = extension_path()
    if not path.exists():
        raise McpError("The Claude extension file is missing from this copy. Update Voice Studio first.")
    if os.name != "nt":
        raise McpError("The Claude extension can only be opened on Windows.")
    os.startfile(str(path))  # noqa: S606 - opens the bundled .mcpb with its default handler
    return {"path": str(path), "message": "Claude Desktop should open the extension. Confirm the install there, then restart Claude."}


def disconnect() -> dict:
    path = config_path()
    data = _read(path)
    servers = data.get("mcpServers") or {}
    if NAME in servers:
        del servers[NAME]
        data["mcpServers"] = servers
        _write(path, data)
    return status() | {"message": "Disconnected. Restart Claude Desktop to apply this."}


# ---------------------------------------------------------------- which copy Claude is running
SEEN = DATA / "mcp_seen.json"      # written by tools\voicestudio_mcp.py each time Claude starts or uses it


def connectors() -> dict:
    """The connector copies Claude has started, newest per route, and whether each is older than this app.
    A connector that started before an update keeps its old tool list until Claude restarts it."""
    try:
        rows = json.loads(SEEN.read_text(encoding="utf-8"))
        rows = rows if isinstance(rows, list) else []
    except Exception:
        rows = []
    newest = {}
    for r in rows:
        if not isinstance(r, dict) or r.get("client") == "self-test":
            continue
        if r.get("last", 0) < time.time() - 7 * 86400:     # not used for a week: that route is gone
            continue
        key = (r.get("client") or "unknown", r.get("via") or "config")
        if key not in newest or r.get("started", 0) > newest[key].get("started", 0):
            newest[key] = r
    app_v = version()
    out = []
    for r in sorted(newest.values(), key=lambda r: r.get("last", 0), reverse=True):
        out.append({"client": r.get("client") or "unknown", "via": r.get("via") or "config",
                    "version": r.get("version") or "unknown", "started": r.get("started"), "last": r.get("last"),
                    "stale": (r.get("version") or "") != app_v})
    stale = [c for c in out if c["stale"]]
    if not out:
        msg = "Claude has not started the Voice Studio connector yet."
    elif stale:
        msg = (f"Claude is running an older Voice Studio connector ({stale[0]['version']}; this app is {app_v}). "
               "Restart the connector in Claude, or quit and reopen Claude, so it loads the new tools.")
    else:
        msg = f"Claude's connector is up to date ({app_v})."
    return {"app_version": app_v, "connectors": out, "stale": bool(stale), "message": msg}


def self_test(timeout: float = 60.0) -> dict:
    """Start the connector the way Claude does, ask it for its tools, and call voicestudio_status once.
    Read-only: nothing is generated and nothing is sent to a cloud service."""
    import subprocess
    if not _script().exists():
        raise McpError("The Voice Studio MCP file is missing from this copy. Update Voice Studio first.")
    msgs = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize",
         "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "self-test"}}},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "voicestudio_status", "arguments": {}}},
    ]
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    env = dict(os.environ, VOICESTUDIO_MCP_SELFTEST="1")
    try:
        p = subprocess.run([str(_python()), "-I", str(_script())], input="\n".join(json.dumps(m) for m in msgs) + "\n",
                           capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout, creationflags=flags, env=env)
    except subprocess.TimeoutExpired:
        return {"ok": False, "message": f"The connector did not answer within {timeout:.0f} seconds."}
    except OSError as e:
        return {"ok": False, "message": f"The connector could not be started: {e}"}
    replies = {}
    for line in (p.stdout or "").splitlines():
        try:
            m = json.loads(line)
            replies[m.get("id")] = m
        except Exception:
            continue
    init = (replies.get(1) or {}).get("result") or {}
    tools = ((replies.get(2) or {}).get("result") or {}).get("tools") or []
    call = (replies.get(3) or {}).get("result") or {}
    status = {}
    try:
        status = json.loads((call.get("content") or [{}])[0].get("text") or "{}")
    except Exception:
        pass
    steps = [
        {"step": "Connector starts", "ok": bool(init), "detail": f"version {(init.get('serverInfo') or {}).get('version', '?')}" if init else (p.stderr or "").strip()[-300:]},
        {"step": "Tools listed", "ok": bool(tools), "detail": f"{len(tools)} tools"},
        {"step": "Status call", "ok": status.get("ok") is True,
         "detail": f"app {status.get('version')}" if status.get("ok") else (status.get("error") or "no answer")},
    ]
    ok = all(s["ok"] for s in steps)
    seen = connectors()
    msg = ("The connector works: it starts, lists its tools and reaches this app." if ok
           else "The connector test failed at: " + next(s["step"] for s in steps if not s["ok"]) + ".")
    return {"ok": ok, "steps": steps, "tools": [t.get("name") for t in tools], "claude": seen,
            "message": msg + " " + seen["message"]}
