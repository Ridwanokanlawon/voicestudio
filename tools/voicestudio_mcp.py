"""Voice Studio as an MCP server, so Claude can use the app on this PC.

Speaks MCP over stdio (newline-delimited JSON-RPC). Standard library only, so
it runs with the app's own Python and needs no extra installs.

  * Episode voiceovers and presets go through tools\\voicestudio_cli.py. That
    script already holds the app's safety rules: cloud voices get one request
    per run and are never retried, and the voice-safe check runs first.
  * Clip sheets, settings and history call the running app on 127.0.0.1. The
    app itself applies the cloud rules (paced cloud mode, the cost limit that
    needs confirm_cost), so no rule is skipped here.
  * Each start and each tool call is noted in data/mcp_seen.json, so the app
    can warn when Claude is still running a connector older than the app.

Voice Studio must be running for any tool to work. Nothing is sent anywhere
else: every request goes to this PC only.
"""
import base64
import json
import os
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROTOCOL = "2024-11-05"
APP = Path(__file__).resolve().parent.parent
CLI = APP / "tools" / "voicestudio_cli.py"
PY = APP / "runtime" / "Scripts" / "python.exe"
if not PY.exists():
    PY = Path(sys.executable)
BASE = f"http://127.0.0.1:{os.environ.get('VOICESTUDIO_PORT', '8765')}"
_open = urllib.request.build_opener(urllib.request.ProxyHandler({}))   # local only, never through a proxy
try:
    VERSION = (APP / "VERSION").read_text(encoding="utf-8").strip()
except OSError:
    VERSION = "unknown"


def _data_dir():
    """The app's data folder, found the same way the app finds it."""
    env = os.environ.get("VOICESTUDIO_DATA")
    if env:
        return Path(env)
    local = os.environ.get("LOCALAPPDATA")
    if local and (Path(local) / "VoiceStudio" / "app" / "server.py").exists():
        return Path(local) / "VoiceStudio" / "data"
    return APP / "data"


SEEN = _data_dir() / "mcp_seen.json"
STARTED = time.time()
CLIENT = {"name": "unknown"}
VIA = "extension" if os.environ.get("VOICESTUDIO_DIR") else "config"


def seen():
    """Note that this connector copy is running, so the app can tell when Claude uses an old one."""
    if os.environ.get("VOICESTUDIO_MCP_SELFTEST"):
        return
    try:
        rows = json.loads(SEEN.read_text(encoding="utf-8")) if SEEN.exists() else []
        rows = rows if isinstance(rows, list) else []
    except Exception:
        rows = []
    me = {"pid": os.getpid(), "client": CLIENT["name"], "via": VIA, "version": VERSION,
          "started": STARTED, "last": time.time()}
    rows = [r for r in rows if isinstance(r, dict) and r.get("pid") != me["pid"]] + [me]
    rows = sorted(rows, key=lambda r: r.get("last", 0))[-20:]
    try:
        SEEN.parent.mkdir(parents=True, exist_ok=True)
        tmp = SEEN.with_name(SEEN.name + f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(rows, indent=2), encoding="utf-8")
        os.replace(tmp, SEEN)
    except OSError:
        pass


def stale_note():
    """This process keeps the tool list it started with. Say so when the app has been updated since."""
    try:
        now = (APP / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return None
    if now and now != VERSION:
        return (f"This Voice Studio connector is version {VERSION}, but the app is now {now}. Restart the Voice Studio "
                "connector in Claude (or quit and reopen Claude) to load the new tools.")
    return None


class ToolError(Exception):
    pass


def log(msg):
    print(msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- helpers
def req(a, key):
    v = a.get(key)
    if v is None or (isinstance(v, str) and not v.strip()):
        raise ToolError(f"Missing '{key}'.")
    return str(v).strip()


def http(path, body=None, timeout=120):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, headers={"Content-Type": "application/json"},
                               method="POST" if body is not None else "GET")
    try:
        with _open.open(r, timeout=timeout) as resp:
            return json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read() or b"{}").get("detail", "")
        except Exception:
            detail = ""
        raise ToolError(detail or f"Voice Studio answered with error {e.code}.")
    except OSError:
        raise ToolError("Voice Studio is not running. Start it from the Start menu or Desktop shortcut, then try again.")


def run_cli(args):
    if not CLI.exists():
        raise ToolError(f"The Voice Studio command script is missing: {CLI}")
    p = subprocess.run([str(PY), "-I", str(CLI), *args], capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    out = (p.stdout or "").strip()
    try:
        return json.loads(out) if out else {"ok": False, "error": (p.stderr or "").strip() or "No answer from Voice Studio."}
    except json.JSONDecodeError:
        raise ToolError((p.stderr or "").strip() or out or "The Voice Studio command gave no readable answer.")


def sheet_text(path):
    """A clip sheet from a .csv, .txt, .md, .xlsx or .docx file, as plain text."""
    p = Path(path)
    if not p.is_file():
        raise ToolError(f"File not found: {path}")
    raw = p.read_bytes()
    if p.suffix.lower() in (".xlsx", ".docx"):
        r = http("/api/parse", {"name": p.name, "b64": base64.b64encode(raw).decode("ascii")})
        return r["text"].replace("\r", "")
    return raw.decode("utf-8-sig", errors="replace").replace("\r", "")


# ---------------------------------------------------------------- tools
def t_status(a):
    return run_cli(["status"])


def t_list_presets(a):
    return run_cli(["presets"])


def t_generate_episode(a):
    args = ["generate", "--preset", req(a, "preset"), "--in", req(a, "script_path"), "--quiet"]
    if a.get("episode"):
        args += ["--episode", str(a["episode"]).strip()]
    if a.get("all_episodes"):
        args.append("--all-episodes")
    if a.get("target"):
        args += ["--target", str(a["target"]).strip()]
    if a.get("no_copy"):
        args.append("--no-copy")
    if a.get("if_exists"):
        args += ["--if-exists", str(a["if_exists"])]
    if a.get("mp3") is True:
        args.append("--mp3")
    elif a.get("mp3") is False:
        args.append("--no-mp3")
    if a.get("accept_warnings"):
        args.append("--accept-warnings")
    if a.get("confirm_cost"):
        args.append("--confirm-cost")
    return run_cli(args)


def t_save_preset(a):
    args = ["save-preset", "--name", req(a, "name"), "--engine", req(a, "engine"), "--voice", req(a, "voice")]
    if a.get("rate") is not None:
        args += ["--rate", str(a["rate"])]
    if a.get("pause_ms") is not None:
        args += ["--pause", str(a["pause_ms"])]
    if a.get("gap_ms") is not None:
        args += ["--gap", str(a["gap_ms"])]
    if a.get("mp3"):
        args.append("--mp3")
    if a.get("target"):
        args += ["--target", str(a["target"]).strip()]
    if a.get("replace"):
        args.append("--replace")
    return run_cli(args)


def t_set_video_folder(a):
    return run_cli(["set-folder", str(a.get("path", "")).strip()])


def t_check_clip_sheet(a):
    return http("/api/clips/preview", {"text": sheet_text(req(a, "path"))})


def t_generate_clips(a):
    body = {
        "text": sheet_text(req(a, "path")),
        "engine": req(a, "engine"),
        "voice": req(a, "voice"),
        "rate": a.get("rate", 1.0),
        "pause_ms": a.get("pause_ms", 700),
        "gap_ms": a.get("gap_ms", 150),
        "params": a.get("params") or {},
        "out_dir": str(a.get("out_dir", "")).strip(),
        "overwrite": bool(a.get("overwrite", False)),
        "mp3": a.get("mp3", True),
        "only": a.get("only") or [],
        "subtitles": bool(a.get("subtitles", False)),
        "cloud_paced": bool(a.get("cloud_paced", False)),
        "resume": bool(a.get("resume", False)),
        "confirm_cost": bool(a.get("confirm_cost", False)),
    }
    job = http("/api/clips/generate", body)
    if not job.get("id"):
        raise ToolError(str(job.get("message") or "Voice Studio did not start the clip job."))
    return {"ok": True, "job_id": job["id"], "status": job.get("status"), "total": job.get("total"),
            "message": job.get("message"),
            "next": "Check progress with voicestudio_job_status and this job_id."}


def t_job_status(a):
    return http("/api/jobs/" + urllib.parse.quote(req(a, "job_id"), safe=""))


def t_set_pronunciations(a):
    """Add, change or remove words in the pronunciation list. The app checks every row, as the Settings tab does."""
    add = a.get("add") or []
    remove = {str(w).strip().lower() for w in (a.get("remove") or []) if str(w).strip()}
    if not add and not remove:
        raise ToolError("Give words to add or to remove.")
    rows = [list(r) for r in (http("/api/state").get("pronunciations") or [])]
    before = {r[0].lower(): r[1] for r in rows}
    asked = []
    for item in add:
        if isinstance(item, dict):
            w, say = str(item.get("word", "")).strip(), str(item.get("say", "")).strip()
        elif isinstance(item, (list, tuple)) and len(item) == 2:
            w, say = str(item[0]).strip(), str(item[1]).strip()
        else:
            raise ToolError("Each item in add needs a word and how to say it.")
        if not w or not say:
            raise ToolError("Each item in add needs a word and how to say it.")
        asked.append([w, say])
    keys = {w.lower() for w, _ in asked} | remove
    rows = [r for r in rows if r[0].lower() not in keys] + asked
    saved = http("/api/settings/pronunciations", {"rows": rows})
    table = saved.get("rows", saved) if isinstance(saved, dict) else saved
    table = table if isinstance(table, list) else []
    after = {r[0].lower(): r[1] for r in table}
    refused = [w for w, say in asked if after.get(w.lower()) != say]
    return {"ok": True,
            "added": [w for w, _ in asked if w.lower() not in before and w.lower() in after],
            "changed": [w for w, say in asked if w.lower() in before and after.get(w.lower()) == say],
            "removed": sorted(w for w in remove if w in before and w not in after),
            "not_found": sorted(w for w in remove if w not in before),
            "refused": refused,
            "note": ("Refused rows break the app's rules: a word up to 60 characters, its spoken form up to 120, "
                     "and at most 300 rows.") if refused else "",
            "count": len(table)}


def t_cloud_usage(a):
    return {"ok": True, **(http("/api/cloud/usage") or {})}


def t_get_settings(a):
    """Settings the app keeps: pronunciations, presets, folders, voices and update options.
    The Azure key is never returned; only whether one is saved, and the region."""
    st = http("/api/state")
    keep = ["version", "engines", "out_root", "data", "installed", "is_installed_copy", "pronunciations",
            "presets", "last_preset", "azure", "update", "busy", "profiles", "mp3", "keyring"]
    out = {k: st.get(k) for k in keep if k in st}
    if isinstance(out.get("azure"), dict):
        out["azure"] = {"configured": out["azure"].get("configured"), "region": out["azure"].get("region")}
    if isinstance(out.get("update"), dict):
        out["update"] = {k: v for k, v in out["update"].items() if k != "token"} | {
            "token_saved": bool(out["update"].get("token"))}
    return {"ok": True, **out}


def t_list_history(a):
    """One page of the history, with the same search, filters and sorting as the app's History card."""
    qs = {k: str(a[k]) for k in ("q", "kind", "engine", "voice", "series", "since", "files", "sort", "page") if a.get(k) not in (None, "")}
    qs["per"] = str(max(5, min(int(a.get("limit") or 25), 100)))
    r = http("/api/history/page?" + urllib.parse.urlencode(qs))
    return {"ok": True, **r}


def t_list_voice_profiles(a):
    return {"ok": True, "profiles": http("/api/profiles")}


def t_setup_status(a):
    return {"ok": True, **(http("/api/setup") or {})}


def t_get_session(a):
    return {"ok": True, "session": http("/api/sessions/" + urllib.parse.quote(req(a, "session_id"), safe=""))}


# ---------------------------------------------------------------- tool list
def schema(props=None, required=()):
    return {"type": "object", "properties": props or {}, "required": list(required), "additionalProperties": False}


ENGINE = {"type": "string", "description": "Engine id, for example qwen, kokoro, chatterbox, openvoice or azure (cloud)."}
VOICE = {"type": "string", "description": "Voice id or label for that engine."}
RATE = {"type": "number", "description": "Speaking rate, 0.8 to 1.2. Default 1.0."}
PAUSE = {"type": "integer", "description": "[pause] length in ms. Default 700."}
GAP = {"type": "integer", "description": "Gap between sentences in ms. Default 150."}
PATH = {"type": "string", "description": "Full path to the file on this PC."}
READ = {"readOnlyHint": True, "destructiveHint": False}
WRITE = {"readOnlyHint": False, "destructiveHint": False}

TOOLS = [
    {"name": "voicestudio_status",
     "description": "Check whether Voice Studio is running, its version, and which engines and voices are ready.",
     "inputSchema": schema(), "annotations": READ, "handler": t_status},
    {"name": "voicestudio_list_presets",
     "description": "List the saved Voice Studio presets (a preset is an engine, voice, speed and pause setup with a name).",
     "inputSchema": schema(), "annotations": READ, "handler": t_list_presets},
    {"name": "voicestudio_generate_episode",
     "description": ("Generate a voiceover from a script file with a saved preset. Use episode to pick one episode "
                     "from a file with several, or all_episodes for every episode (local engines only). Cloud voices "
                     "send exactly one request per call; the voice-safe check runs first and stops the run on warnings "
                     "unless accept_warnings is true. Can take minutes. If the file is already in the video folder, "
                     "if_exists decides what happens. A cloud run above the confirm limit is refused with its characters and "
                     "cost until confirm_cost is true: ask the user first."),
     "inputSchema": schema({
         "preset": {"type": "string", "description": "Preset name, for example 'WCGW - Harry'."},
         "script_path": {"type": "string", "description": "Script file: .txt, .md or .docx."},
         "episode": {"type": "string", "description": "Episode code, for example EP22."},
         "all_episodes": {"type": "boolean", "description": "Every episode in the file, one after another (local engines only)."},
         "target": {"type": "string", "description": "Target length in seconds, for example 45 or 40-50. Only reported."},
         "no_copy": {"type": "boolean", "description": "Do not copy the result to the video folder."},
         "if_exists": {"type": "string", "enum": ["version", "skip", "overwrite"],
                       "description": "When the file already exists in the video folder. Default version (keeps the old one as _v2)."},
         "mp3": {"type": "boolean", "description": "Also save an MP3. Omit to use the preset's setting."},
         "accept_warnings": {"type": "boolean", "description": "Send to a cloud voice even if the voice-safe check has warnings."},
         "confirm_cost": {"type": "boolean", "description": "The user has agreed to the cloud cost the app reported. Only set after asking them."},
     }, ["preset", "script_path"]), "annotations": WRITE, "handler": t_generate_episode},
    {"name": "voicestudio_save_preset",
     "description": "Save a preset (name, engine, voice, speed, pauses). An existing preset with the same name is kept unless replace is true.",
     "inputSchema": schema({
         "name": {"type": "string"}, "engine": ENGINE, "voice": VOICE, "rate": RATE, "pause_ms": PAUSE, "gap_ms": GAP,
         "mp3": {"type": "boolean"}, "target": {"type": "string", "description": "Target length in seconds, for example 40-50."},
         "replace": {"type": "boolean", "description": "Change the preset if one with this name exists."},
     }, ["name", "engine", "voice"]), "annotations": WRITE, "handler": t_save_preset},
    {"name": "voicestudio_set_video_folder",
     "description": "Set the video folder where finished EPxx_audio.wav files are copied. An empty path switches copying off.",
     "inputSchema": schema({"path": {"type": "string", "description": "Folder path, or empty to switch off."}}),
     "annotations": WRITE, "handler": t_set_video_folder},
    {"name": "voicestudio_check_clip_sheet",
     "description": ("Read a clip sheet (one row per audio file: file name, kind, voice, text) and report what it holds and "
                     "any problems. Makes no audio."),
     "inputSchema": schema({"path": PATH}, ["path"]), "annotations": READ, "handler": t_check_clip_sheet},
    {"name": "voicestudio_generate_clips",
     "description": ("Generate one audio file per row of a clip sheet. Local engines run as fast as they can. A cloud "
                     "voice (azure) needs cloud_paced: true and then sends one request every 4 seconds, at most 60 clips "
                     "per run, and stops at the first failure with no retries; run it again with resume: true and the same "
                     "out_dir to make only the clips that are missing. A cloud run above the confirm limit is refused "
                     "until confirm_cost is true: show the user the characters and cost from the refusal first. Starts a "
                     "background job and returns its job_id straight away; check progress with voicestudio_job_status. "
                     "Refuses to overwrite files unless overwrite is true."),
     "inputSchema": schema({
         "path": PATH, "engine": ENGINE, "voice": VOICE, "rate": RATE, "pause_ms": PAUSE, "gap_ms": GAP,
         "out_dir": {"type": "string", "description": "Full folder path for the files. Empty uses the app's default folder."},
         "overwrite": {"type": "boolean"}, "mp3": {"type": "boolean", "description": "Default true."},
         "only": {"type": "array", "items": {"type": "string"}, "description": "Re-record just these file names."},
         "subtitles": {"type": "boolean", "description": "Also save an .srt beside each file."},
         "cloud_paced": {"type": "boolean", "description": "Allow a cloud voice: paced at one request every 4 s, at most 60 clips, stops at the first failure."},
         "resume": {"type": "boolean", "description": "Skip clips whose MP3 is already in out_dir and make the rest. Needs out_dir."},
         "confirm_cost": {"type": "boolean", "description": "The user has agreed to the cloud cost the app reported. Only set after asking them."},
     }, ["path", "engine", "voice"]), "annotations": WRITE, "handler": t_generate_clips},
    {"name": "voicestudio_job_status",
     "description": "Check a background job (for example a clip job) from voicestudio_generate_clips: its status, progress and any error.",
     "inputSchema": schema({"job_id": {"type": "string"}}, ["job_id"]), "annotations": READ, "handler": t_job_status},
    {"name": "voicestudio_get_settings",
     "description": "Read what the app has saved: pronunciations, presets, folders, engines, voice profile limits and update options. The Azure key is never returned, only whether one is saved.",
     "inputSchema": schema(), "annotations": READ, "handler": t_get_settings},
    {"name": "voicestudio_list_history",
     "description": ("List generated audio from the app's history, one page at a time, with search and filters. "
                     "Returns items, total (after filters), total_all, page, pages, and the engines and voices seen."),
     "inputSchema": schema({
         "q": {"type": "string", "description": "Words to find in the text, file name, voice or path."},
         "kind": {"type": "string", "enum": ["clip", "episode", "script", "preview"]},
         "engine": {"type": "string", "description": "Engine name exactly as history shows it, for example Kokoro."},
         "voice": {"type": "string", "description": "Voice name exactly as history shows it."},
         "series": {"type": "string", "description": "Clip series, the part of a clip name before the first dash (pw for pw-1-3)."},
         "since": {"type": "string", "enum": ["all", "today", "7d", "30d"]},
         "files": {"type": "string", "enum": ["all", "exists", "missing"], "description": "Whether the audio file is still on disk."},
         "sort": {"type": "string", "enum": ["newest", "oldest", "name", "longest", "shortest"]},
         "page": {"type": "integer", "description": "Page number, from 1."},
         "limit": {"type": "integer", "description": "Items a page, 5 to 100. Default 25."},
     }), "annotations": READ, "handler": t_list_history},
    {"name": "voicestudio_list_voice_profiles",
     "description": "List the custom voice profiles saved in the app and their status.",
     "inputSchema": schema(), "annotations": READ, "handler": t_list_voice_profiles},
    {"name": "voicestudio_setup_status",
     "description": "Check the app's setup: which engine packs are installed and whether a setup is running.",
     "inputSchema": schema(), "annotations": READ, "handler": t_setup_status},
    {"name": "voicestudio_get_session",
     "description": "Read one saved session (a past generation) by its session_id.",
     "inputSchema": schema({"session_id": {"type": "string"}}, ["session_id"]), "annotations": READ, "handler": t_get_session},
    {"name": "voicestudio_set_pronunciations",
     "description": ("Change the pronunciation list: add or replace words (written form and how to say it) and remove "
                     "words. The change applies to every engine from the next generation on. The app checks each row "
                     "the same way the Settings tab does."),
     "inputSchema": schema({
         "add": {"type": "array", "description": "Words to add or replace.",
                 "items": {"type": "object", "properties": {"word": {"type": "string"}, "say": {"type": "string"}},
                           "required": ["word", "say"], "additionalProperties": False}},
         "remove": {"type": "array", "items": {"type": "string"}, "description": "Written forms to remove."},
     }), "annotations": {"readOnlyHint": False, "destructiveHint": True}, "handler": t_set_pronunciations},
    {"name": "voicestudio_cloud_usage",
     "description": ("How many characters this app has sent to Azure this month, the free allowance left, the list "
                     "prices, and the size above which a cloud run needs confirm_cost."),
     "inputSchema": schema(), "annotations": READ, "handler": t_cloud_usage},
]
BY_NAME = {t["name"]: t for t in TOOLS}


# ---------------------------------------------------------------- MCP plumbing
def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")   # ASCII-safe JSON, so Windows code pages cannot break it
    sys.stdout.flush()


def reply(id_, result=None, error=None):
    msg = {"jsonrpc": "2.0", "id": id_}
    if error is not None:
        msg["error"] = error
    else:
        msg["result"] = result
    send(msg)


def call_tool(name, args):
    tool = BY_NAME.get(name)
    if tool is None:
        return {"ok": False, "error": f"Unknown tool: {name}"}
    try:
        return tool["handler"](args or {})
    except ToolError as e:
        return {"ok": False, "error": str(e)}
    except Exception as e:                      # never let one bad call kill the server
        log(traceback.format_exc())
        return {"ok": False, "error": f"{type(e).__name__}: {e}"}


def handle(msg):
    method = msg.get("method")
    id_ = msg.get("id")
    params = msg.get("params") or {}
    if id_ is None:                              # notifications (for example notifications/initialized): no reply
        return
    if method == "initialize":
        CLIENT["name"] = str((params.get("clientInfo") or {}).get("name") or "unknown")[:60]
        seen()
        reply(id_, {"protocolVersion": params.get("protocolVersion", PROTOCOL),
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "voicestudio", "version": VERSION}})
    elif method == "ping":
        reply(id_, {})
    elif method == "tools/list":
        reply(id_, {"tools": [{k: v for k, v in t.items() if k != "handler"} for t in TOOLS]})
    elif method == "tools/call":
        seen()
        res = call_tool(params.get("name", ""), params.get("arguments"))
        note = stale_note()
        if note and isinstance(res, dict):
            res["connector_warning"] = note
        reply(id_, {"content": [{"type": "text", "text": json.dumps(res, indent=2, ensure_ascii=False)}],
                    "isError": res.get("ok") is False})
    else:
        reply(id_, error={"code": -32601, "message": f"Method not found: {method}"})


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        try:
            handle(msg)
        except Exception:
            log(traceback.format_exc())


if __name__ == "__main__":
    main()
