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

from .paths import ROOT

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
