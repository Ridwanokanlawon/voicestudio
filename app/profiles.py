"""Voice profiles: a short reference recording of the user's own voice (or a
voice they have written permission to use). Stored only on this PC, in
data\\profiles. Nothing here is ever uploaded or put in a share zip."""
import datetime
import json
import re
import shutil
import uuid

import numpy as np

from . import audio
from .paths import DATA

DIR = DATA / "profiles"
PENDING = DATA / "tmp"
MIN_S, MAX_S = 10.0, 30.0
PID = re.compile(r"^[0-9a-f]{12}$")
PASSAGE = ("Good morning. My name is Ridwan, and I help small businesses keep their cloud systems safe and "
           "simple. Every week I look at one thing that could go wrong, why it happens, and the three fixes "
           "that stop it. Clear steps, no jargon, and nothing you can't do today.")
CONSENT = "This is my voice, or I have the speaker's written permission"


class ProfileError(Exception):
    pass


def _db(x):
    return 20 * np.log10(max(float(x), 1e-9))


def check(path):
    """Look at a recording and explain any problem in plain words.
    Returns (trimmed_audio, sample_rate, report)."""
    a, sr = audio.read_wav(path)
    problems = []
    if a.size < sr:
        return a, sr, {"ok": False, "duration": 0, "problems": [
            "The recording is empty or under one second. Check that the right microphone is selected."]}
    peak = float(np.abs(a).max())
    win = max(1, int(sr * 0.02))
    n = a.size // win
    rms = np.sqrt((a[: n * win].reshape(n, win) ** 2).mean(axis=1) + 1e-12)
    noise, speech = float(np.percentile(rms, 5)), float(np.percentile(rms, 90))
    snr = _db(speech) - _db(noise)
    clipped = float((np.abs(a) >= 0.985).mean())
    trimmed = audio.trim(a, sr, db=max(-50.0, min(-30.0, _db(noise) + 10)), keep_ms=150)
    dur = trimmed.size / sr
    if peak < 0.05:
        problems.append("The recording is very quiet. Move closer to the microphone or raise its level in Windows sound settings.")
    if clipped > 0.0005:
        problems.append("The recording is too loud and distorts (clipping). Move back a little or lower the microphone level.")
    if dur < MIN_S:
        problems.append(f"Only {dur:.0f} seconds of speech were found. Read the whole passage: 10 to 30 seconds are needed.")
    elif dur > MAX_S:
        problems.append(f"The recording has {dur:.0f} seconds of speech. Keep it between 10 and 30 seconds: read the passage once.")
    if peak >= 0.05 and (snr < 20 or _db(noise) > -38):
        problems.append("There is too much background noise (fan, traffic, music or room echo). Record somewhere quieter, close to the microphone.")
    report = {"ok": not problems, "problems": problems, "duration": round(dur, 1),
              "peak_db": round(_db(peak), 1), "noise_db": round(_db(noise), 1), "snr_db": round(snr, 1),
              "trimmed_s": round((a.size - trimmed.size) / sr, 1)}
    return trimmed, sr, report


def check_upload(wav_bytes: bytes):
    PENDING.mkdir(parents=True, exist_ok=True)
    token = uuid.uuid4().hex[:12]
    raw = PENDING / f"upload_{token}.wav"
    raw.write_bytes(wav_bytes)
    try:
        trimmed, sr, report = check(raw)
    except Exception:
        raise ProfileError("That file could not be read as audio.")
    finally:
        raw.unlink(missing_ok=True)
    for old in PENDING.glob("pending_*.wav"):          # only the latest take is kept
        old.unlink(missing_ok=True)
    if report["ok"]:
        audio.write_wav(PENDING / f"pending_{token}.wav", trimmed, sr)
        report["token"] = token
    return report


# ---------------------------------------------------------------- takes and the files each engine reads
# A profile keeps up to MAX_TAKES recordings in takes\. From them two files are made:
#   ref.wav     every take joined, for OpenVoice, which measures the voice over the whole recording
#   ref_cb.wav  the cleanest 10 seconds of one take, for Chatterbox, which only listens to the first
#               10 seconds of what it is given (and to the first 6 most of all)
MAX_TAKES = 4
FORMAT = 2              # raise when the way ref.wav / ref_cb.wav are made changes, so profiles are redone
CB_WINDOW_S = 10.0
OV_MAX_S = 90.0
SAMPLE_TEXT = ("Here is a short test of this voice profile. If it sounds like the real voice, "
               "with the same pace and warmth, the profile is ready to use.")


def _dir(pid):
    get(pid)
    return DIR / pid


def _takes(d):
    t = d / "takes"
    if not t.exists() and (d / "ref.wav").exists():      # a profile from before takes: its recording is take 1
        t.mkdir()
        shutil.copy2(d / "ref.wav", t / "take_1.wav")
    return sorted(t.glob("take_*.wav"), key=lambda f: int(f.stem.split("_")[1])) if t.exists() else []


def _frames(a, sr):
    win = max(1, int(sr * 0.02))
    n = a.size // win
    rms = np.sqrt((a[: n * win].reshape(n, win) ** 2).mean(axis=1) + 1e-12)
    return win, 20 * np.log10(np.maximum(rms, 1e-9))


def best_window(a, sr, seconds=CB_WINDOW_S):
    """The steadiest stretch of speech, at most `seconds` long, starting where a word starts and ending in a
    pause where it can. Returns (start_sample, end_sample, score, details)."""
    win, db = _frames(a, sr)
    if db.size == 0:
        return 0, a.size, 0.0, {}
    noise = float(np.percentile(db, 10))
    thr = max(noise + 12.0, float(db.max()) - 35.0)
    voiced = db > thr
    clip = np.abs(a) >= 0.985
    w = int(seconds / 0.02)
    full = min(w, db.size)                  # a take of 10 seconds or more always gives a full 10 seconds
    onsets = [0] + [i for i in range(1, db.size) if voiced[i] and not voiced[max(0, i - 8):i].any()]
    best = None
    for s0 in onsets:
        e0 = min(db.size, s0 + w)
        seg = voiced[s0:e0]
        if seg.size < full - 5:             # shorter stretches near the end give the engine less to go on
            continue
        gap = run = 0
        for v in seg:
            run = 0 if v else run + 1
            gap = max(gap, run)
        gap_s = gap * 0.02
        ratio = float(seg.mean())
        spread = float(np.std(db[s0:e0][seg])) if seg.any() else 20.0
        clip_frac = float(clip[s0 * win:e0 * win].mean()) if e0 > s0 else 0.0
        score = ratio - 0.15 * max(0.0, gap_s - 0.5) - 0.02 * max(0.0, spread - 6.0) - 50.0 * clip_frac
        if best is None or score > best[2]:
            best = (s0, e0, score, {"speech": round(ratio, 2), "longest_pause_s": round(gap_s, 2),
                                    "level_spread_db": round(spread, 1)})
    if best is None:
        return 0, min(a.size, int(seconds * sr)), 0.0, {}
    s0, e0, score, info = best
    if e0 - s0 >= w and e0 < db.size:                    # end in the quietest moment of the last second
        tail = db[max(s0, e0 - 50):e0]
        e0 = max(s0, e0 - 50) + int(np.argmin(tail)) + 1
    return s0 * win, min(a.size, e0 * win), round(score, 3), info


def rebuild(pid):
    """Make ref.wav (OpenVoice) and ref_cb.wav (Chatterbox) from the takes, and note what was picked."""
    d = _dir(pid)
    takes = _takes(d)
    if not takes:
        raise ProfileError("This profile has no recording. Re-record it.")
    joined, sr0, info, best = [], None, [], None
    for n, f in enumerate(takes, 1):
        a, sr = audio.read_wav(f)
        a = audio.mono(a)
        if sr0 is None:
            sr0 = sr
        elif sr != sr0:
            a = audio.resample(a, sr, sr0)
        st, en, score, why = best_window(a, sr0)
        info.append({"n": n, "duration": round(a.size / sr0, 1), "score": score})
        if best is None or score > best[0]:
            best = (score, n, a[st:en], round(st / sr0, 1), round(en / sr0, 1), why)
        joined.append(a)
        joined.append(np.zeros(int(0.35 * sr0), dtype=np.float32))
    full = np.concatenate(joined[:-1])[: int(OV_MAX_S * sr0)]
    tmp = d / "ref.tmp.wav"
    audio.write_wav(tmp, full, sr0)
    tmp.replace(d / "ref.wav")
    cb = audio.fade(best[2].astype(np.float32), sr0, ms=30)
    audio.write_wav(d / "ref_cb.tmp.wav", cb, sr0)
    (d / "ref_cb.tmp.wav").replace(d / "ref_cb.wav")
    for old in d.glob("sample_*.wav"):                     # samples were made from the old recording
        old.unlink(missing_ok=True)
    p = get(pid)
    p.update(takes=info, duration=round(sum(t["duration"] for t in info), 1), format=FORMAT,
             chatterbox={"take": best[1], "start": best[3], "end": best[4], **best[5]},
             updated=datetime.datetime.now().isoformat(timespec="seconds"))
    (d / "profile.json").write_text(json.dumps(p, indent=2), encoding="utf-8")
    return p


def _pending(token):
    src = PENDING / f"pending_{token}.wav"
    if not PID.match(token or "") or not src.exists():
        raise ProfileError("Record or import the voice again, then save.")
    return src


def add_take(pid, token, consent):
    if consent is not True:
        raise ProfileError("Tick the consent box first.")
    d = _dir(pid)
    takes = _takes(d)
    if len(takes) >= MAX_TAKES:
        raise ProfileError(f"A profile holds at most {MAX_TAKES} takes. Remove one first.")
    nxt = max([int(f.stem.split("_")[1]) for f in takes] + [0]) + 1
    shutil.move(str(_pending(token)), d / "takes" / f"take_{nxt}.wav")
    return rebuild(pid)


def replace_recording(pid, token, consent):
    """New recording, same profile: the name and id stay, so presets that use it keep working."""
    if consent is not True:
        raise ProfileError("Tick the consent box first.")
    d = _dir(pid)
    src = _pending(token)
    t = d / "takes"
    if t.exists():
        shutil.rmtree(t)
    t.mkdir()
    shutil.move(str(src), t / "take_1.wav")
    p = get(pid)
    p["consent_at"] = datetime.datetime.now().isoformat(timespec="seconds")
    (d / "profile.json").write_text(json.dumps(p, indent=2), encoding="utf-8")
    return rebuild(pid)


def remove_take(pid, n):
    d = _dir(pid)
    takes = _takes(d)
    if len(takes) <= 1:
        raise ProfileError("A profile needs at least one take. Re-record it or delete the profile instead.")
    if not 1 <= int(n) <= len(takes):
        raise ProfileError("That take does not exist.")
    takes[int(n) - 1].unlink()
    for i, f in enumerate(_takes(d), 1):                    # keep the numbering 1, 2, 3...
        if f.name != f"take_{i}.wav":
            f.rename(f.with_name(f"take_{i}.wav"))
    return rebuild(pid)


def take_path(pid, n):
    takes = _takes(_dir(pid))
    if not 1 <= int(n) <= len(takes):
        raise ProfileError("That take does not exist.")
    return takes[int(n) - 1]


def sample_path(pid, engine_id):
    if engine_id not in ("chatterbox", "openvoice"):
        raise ProfileError("Samples are made with Chatterbox or OpenVoice.")
    return _dir(pid) / f"sample_{engine_id}.wav"


def all_profiles():
    out = []
    if DIR.exists():
        for d in DIR.iterdir():
            try:
                p = json.loads((d / "profile.json").read_text(encoding="utf-8"))
                if p.get("format") != FORMAT and PID.match(d.name):
                    try:
                        p = rebuild(d.name)           # made the old way: redo it so the list shows what engines get
                    except Exception:
                        pass
                p.setdefault("takes", [{"n": 1, "duration": p.get("duration", 0), "score": None}])
                p["samples"] = sorted(f.stem.split("_", 1)[1] for f in d.glob("sample_*.wav"))
                out.append(p)
            except Exception:
                pass
    return sorted(out, key=lambda p: p["created"], reverse=True)


def get(pid):
    if not PID.match(pid or "") or not (DIR / pid / "profile.json").exists():
        raise ProfileError("That voice profile no longer exists.")
    return json.loads((DIR / pid / "profile.json").read_text(encoding="utf-8"))


def ref_path(pid, engine_id=None):
    """The file an engine should read: the best 10 seconds for Chatterbox, every take for the rest."""
    d = DIR / pid
    get(pid)
    if (not (d / "takes").exists() or get(pid).get("format") != FORMAT
            or (engine_id == "chatterbox" and not (d / "ref_cb.wav").exists())):
        try:
            rebuild(pid)                              # profiles saved before takes existed
        except Exception:
            pass
    if engine_id == "chatterbox" and (d / "ref_cb.wav").exists():
        return d / "ref_cb.wav"
    return d / "ref.wav"


def create(token, name, consent):
    if consent is not True:
        raise ProfileError("Tick the consent box first: profiles are only for your own voice, or a voice you have written permission to use.")
    name = re.sub(r"\s+", " ", name or "").strip()[:40]
    if not name:
        raise ProfileError("Give the profile a name.")
    src = _pending(token)
    pid = uuid.uuid4().hex[:12]
    d = DIR / pid
    (d / "takes").mkdir(parents=True)
    shutil.move(str(src), d / "takes" / "take_1.wav")
    p = {"id": pid, "name": name, "created": datetime.datetime.now().isoformat(timespec="seconds"),
         "duration": 0, "consent": CONSENT, "consent_at": datetime.datetime.now().isoformat(timespec="seconds")}
    (d / "profile.json").write_text(json.dumps(p, indent=2), encoding="utf-8")
    return rebuild(pid)


def rename(pid, name):
    p = get(pid)
    name = re.sub(r"\s+", " ", name or "").strip()[:40]
    if not name:
        raise ProfileError("Give the profile a name.")
    p["name"] = name
    (DIR / pid / "profile.json").write_text(json.dumps(p, indent=2), encoding="utf-8")
    return p


def delete(pid):
    get(pid)
    shutil.rmtree(DIR / pid)
