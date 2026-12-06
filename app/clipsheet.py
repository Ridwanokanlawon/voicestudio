"""Clip sheets: one audio file per row of a script, named by its first column.

Two layouts are read:
  1. A table (CSV or tab-separated) with a header row that has a 'file' column
     and a 'text' column. Optional columns: 'when', 'words'.
  2. The layout a course document copies out as: a clip id line (ph-1-1), a
     'when it plays' line (Narration, Question, After the safe choice,
     After a wrong choice), an optional screen label, then the spoken text
     followed by a TAB and the word count the author wrote.
"""
import csv
import io
import re

ID_RE = re.compile(r"^[A-Za-z]+-[A-Za-z0-9]+-\d+$")
COUNT_RE = re.compile(r"^(.*\S)\t\s*(\d+)\s*$")
WPM = 140                                   # the course pace: about 140 words a minute
KINDS = ("Narration", "Question", "After the safe choice", "After a wrong choice")


def words(text: str) -> int:
    return len(text.split())


def _table(lines):
    """Rows from a CSV or TSV that has a header with 'file' and 'text'."""
    head = lines[0]
    delim = "\t" if head.count("\t") >= head.count(",") else ","
    rows = list(csv.DictReader(io.StringIO("\n".join(lines)), delimiter=delim))
    clips = []
    for i, r in enumerate(rows, start=2):
        r = {(k or "").strip().lower(): (v or "").strip() for k, v in r.items()}
        clips.append({"row": i, "file": r.get("file", ""), "when": r.get("when", ""),
                      "text": r.get("text", ""),
                      "expected": int(r["words"]) if r.get("words", "").isdigit() else None})
    return clips


def _layout(lines):
    """The course-document layout described above."""
    clips, cur, expect_when = [], None, False
    for n, raw in enumerate(lines, start=1):
        line = raw.strip()
        head, _, rest = line.partition("\t")
        if ID_RE.match(head.strip()):              # 'ph-1-1<TAB>Narration' on one line, or the id alone
            cur = {"row": n, "file": head.strip(), "when": rest.strip(), "text": "", "expected": None}
            clips.append(cur)
            expect_when = not rest.strip()
            continue
        if cur is None:
            continue
        if expect_when:
            cur["when"] = line
            expect_when = False
            continue
        m = COUNT_RE.match(raw.rstrip())
        if m and not cur["text"]:
            cur["text"] = m.group(1).strip()
            cur["expected"] = int(m.group(2))
    return clips


def parse(text: str) -> dict:
    """-> {'format', 'clips': [...], 'problems': [...], 'words', 'minutes'}."""
    lines = [l for l in text.replace("\r", "").split("\n")]
    while lines and not lines[-1].strip():
        lines.pop()
    problems = []
    first = next((l for l in lines if l.strip()), "")
    if first.lower().startswith("file") and ("," in first or "\t" in first):
        fmt, clips = "table", _table([l for l in lines if l.strip()])
    else:
        fmt, clips = "layout", _layout(lines)

    seen = set()
    for c in clips:
        c["file"] = c["file"].strip()
        c["words"] = words(c["text"])
        where = f"{c['file'] or 'row ' + str(c['row'])}"
        if not c["file"]:
            problems.append(f"{where}: no file name")
        elif not re.match(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$", c["file"]):
            problems.append(f"{where}: the file name may use only letters, digits, - and _")
        elif c["file"].lower() in seen:
            problems.append(f"{where}: this file name appears more than once")
        seen.add(c["file"].lower())
        if not c["text"]:
            problems.append(f"{where}: no text to speak")
        elif c["when"] and c["when"] not in KINDS and fmt == "layout":
            problems.append(f"{where}: unknown kind '{c['when']}'")
        if c["expected"] is not None and c["text"] and c["expected"] != c["words"]:
            problems.append(f"{where}: the sheet says {c['expected']} words, the text has {c['words']}. "
                            "Check the text was copied in full.")
    total = sum(c["words"] for c in clips)
    return {"format": fmt, "clips": clips, "problems": problems, "words": total,
            "minutes": round(total / WPM, 1)}


def is_sheet(text: str) -> bool:
    """Quick check the page uses to offer 'Generate all clips'."""
    ids = sum(1 for l in text.replace("\r", "").split("\n") if ID_RE.match(l.strip().partition("\t")[0].strip()))
    first = text.lstrip().split("\n", 1)[0].lower()
    return ids >= 2 or (first.startswith("file") and ("," in first or "\t" in first) and "text" in first)


SAMPLE = (
    "file,when,text,words\r\n"
    "ph-0-1,Narration,\"Before you start, here are five quick questions. This is not a test and nothing is recorded. "
    "It simply shows you which lessons to watch most closely.\",27\r\n"
    "ph-1-1,Narration,\"Most break-ins do not start with clever code. They start with an ordinary message, "
    "and a person who is busy.\",20\r\n"
    "ph-1-4,Question,\"Here is a quick check. Which of these can an attacker fake? Take a moment and choose.\",17\r\n"
    "ph-1-5,After the safe choice,\"That is right. All of them can be faked. None of them proves who is really "
    "writing to you.\",19\r\n"
    "ph-1-6,After a wrong choice,\"Not quite. That one can be copied as easily as the others. Look again.\",14\r\n"
)
