"""Voice Studio as an MCP server, so Claude can use the app on this PC.

Speaks MCP over stdio (newline-delimited JSON-RPC). Standard library only, so
it runs with the app's own Python and needs no extra installs.

  * Episode voiceovers and presets go through tools\\voicestudio_cli.py. That
    script already holds the app's safety rules: cloud voices get one request
    per run and are never retried, and the voice-safe check runs first.
  * Clip sheets call the running app on 127.0.0.1. The app itself refuses
    cloud voices for clip sheets, so no rule is skipped here.

Voice Studio must be running for any tool to work. Nothing is sent anywhere
else: every request goes to this PC only.
"""
import base64
import json
import os
import subprocess
import sys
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
    }
    job = http("/api/clips/generate", body)
    if not job.get("id"):
        raise ToolError(str(job.get("message") or "Voice Studio did not start the clip job."))
    return {"ok": True, "job_id": job["id"], "status": job.get("status"), "total": job.get("total"),
            "message": job.get("message"),
            "next": "Check progress with voicestudio_job_status and this job_id."}


def t_job_status(a):
    return http("/api/jobs/" + urllib.parse.quote(req(a, "job_id"), safe=""))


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
    rows = http("/api/history") or []
    limit = a.get("limit")
    if limit is not None:
        rows = rows[: max(1, min(int(limit), 500))]
    return {"ok": True, "count": len(rows), "items": rows}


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
                     "if_exists decides what happens."),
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
                     "per run, and stops at the first failure with no retries; use only to run the rest. Starts a "
                     "background job and returns its job_id straight away; check progress with voicestudio_job_status. "
                     "Refuses to overwrite files unless overwrite is true."),
     "inputSchema": schema({
         "path": PATH, "engine": ENGINE, "voice": VOICE, "rate": RATE, "pause_ms": PAUSE, "gap_ms": GAP,
         "out_dir": {"type": "string", "description": "Full folder path for the files. Empty uses the app's default folder."},
         "overwrite": {"type": "boolean"}, "mp3": {"type": "boolean", "description": "Default true."},
         "only": {"type": "array", "items": {"type": "string"}, "description": "Re-record just these file names."},
         "subtitles": {"type": "boolean", "description": "Also save an .srt beside each file."},
         "cloud_paced": {"type": "boolean", "description": "Allow a cloud voice: paced at one request every 4 s, at most 60 clips, stops at the first failure."},
     }, ["path", "engine", "voice"]), "annotations": WRITE, "handler": t_generate_clips},
    {"name": "voicestudio_job_status",
     "description": "Check a background job (for example a clip job) from voicestudio_generate_clips: its status, progress and any error.",
     "inputSchema": schema({"job_id": {"type": "string"}}, ["job_id"]), "annotations": READ, "handler": t_job_status},
    {"name": "voicestudio_get_settings",
     "description": "Read what the app has saved: pronunciations, presets, folders, engines, voice profile limits and update options. The Azure key is never returned, only whether one is saved.",
     "inputSchema": schema(), "annotations": READ, "handler": t_get_settings},
    {"name": "voicestudio_list_history",
     "description": "List recent generated audio from the app's history, newest first when the app keeps that order.",
     "inputSchema": schema({"limit": {"type": "integer", "description": "How many to return, 1 to 500."}}), "annotations": READ, "handler": t_list_history},
    {"name": "voicestudio_list_voice_profiles",
     "description": "List the custom voice profiles saved in the app and their status.",
     "inputSchema": schema(), "annotations": READ, "handler": t_list_voice_profiles},
    {"name": "voicestudio_setup_status",
     "description": "Check the app's setup: which engine packs are installed and whether a setup is running.",
     "inputSchema": schema(), "annotations": READ, "handler": t_setup_status},
    {"name": "voicestudio_get_session",
     "description": "Read one saved session (a past generation) by its session_id.",
     "inputSchema": schema({"session_id": {"type": "string"}}, ["session_id"]), "annotations": READ, "handler": t_get_session},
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
        reply(id_, {"protocolVersion": params.get("protocolVersion", PROTOCOL),
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "voicestudio", "version": VERSION}})
    elif method == "ping":
        reply(id_, {})
    elif method == "tools/list":
        reply(id_, {"tools": [{k: v for k, v in t.items() if k != "handler"} for t in TOOLS]})
    elif method == "tools/call":
        res = call_tool(params.get("name", ""), params.get("arguments"))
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
