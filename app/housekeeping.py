"""Old backups the app makes and never removes by itself: the copies of replaced
files kept by each update (data/backups), leftover download folders from
updates (data/updates), and the backups of Claude Desktop's settings file
made by the Connect button. Nothing is deleted unless the user clicks Clean up
in Settings, and the newest copies are always kept."""
import shutil
import time
from pathlib import Path

from . import settings
from .paths import DATA

DEFAULT_KEEP = 5


def keep_count() -> int:
    try:
        return max(1, min(int(settings.prefs().get("keep_backups", DEFAULT_KEEP)), 50))
    except (TypeError, ValueError):
        return DEFAULT_KEEP


def _size(p: Path) -> int:
    try:
        if p.is_file():
            return p.stat().st_size
        return sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
    except OSError:
        return 0


def _newest_first(paths):
    def mt(p):
        try:
            return p.stat().st_mtime
        except OSError:
            return 0
    return sorted(paths, key=mt, reverse=True)


def _claude_backups():
    try:
        from . import mcpconnect
        folder = mcpconnect.config_path().parent
    except Exception:
        return []
    if not folder.is_dir():
        return []
    return list(folder.glob("claude_desktop_config.backup-*.json"))


def candidates(keep=None) -> dict:
    """What Clean up would delete, without deleting anything."""
    keep = keep_count() if keep is None else max(1, min(int(keep), 50))
    items = []
    backups = DATA / "backups"
    if backups.is_dir():
        for p in _newest_first([d for d in backups.iterdir() if d.is_dir()])[keep:]:
            items.append({"path": str(p), "what": "Files replaced by an earlier update", "bytes": _size(p)})
    updates = DATA / "updates"
    if updates.is_dir():
        hour_ago = time.time() - 3600           # a folder younger than this may be an update in progress
        for p in updates.iterdir():
            try:
                old = p.stat().st_mtime < hour_ago
            except OSError:
                old = False
            if old:
                items.append({"path": str(p), "what": "Leftover update download", "bytes": _size(p)})
    for p in _newest_first(_claude_backups())[keep:]:
        items.append({"path": str(p), "what": "Backup of Claude Desktop's settings file", "bytes": _size(p)})
    return {"keep": keep, "items": [dict(i, mb=round(i["bytes"] / 2 ** 20, 2)) for i in items],
            "total_mb": round(sum(i["bytes"] for i in items) / 2 ** 20, 2)}


def clean(keep=None) -> dict:
    allowed = [(DATA / "backups").resolve(), (DATA / "updates").resolve()]
    for p in _claude_backups():
        allowed.append(p.parent.resolve())
        break
    done, failed = [], []
    for it in candidates(keep)["items"]:
        p = Path(it["path"])
        try:
            rp = p.resolve()
            if not any(rp.parent == a for a in allowed):     # only direct children of the known folders
                raise RuntimeError("outside the backup folders, left alone")
            if p.is_dir():
                shutil.rmtree(p)
            else:
                p.unlink()
            done.append(it["path"])
        except Exception as e:
            failed.append(f"{it['path']}: {e}")
    return {"deleted": done, "failed": failed}
