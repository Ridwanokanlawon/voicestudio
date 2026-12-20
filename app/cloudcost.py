"""What a cloud (Azure) run will cost, and how much has been sent this month.

Prices are Azure's list prices for East US (December 2026): neural voices
$15 per million characters, HD voices $22 per million. The free tier (F0)
includes 500,000 neural characters a month. The app cannot see your Azure
bill, so these are estimates: the month's count is what this app sent from
this PC, not what other programs sent with the same key.
"""
import json
import threading
import time

from . import pron, settings
from .paths import DATA

PRICE_PER_M = {"neural": 15.0, "hd": 22.0}
FREE_MONTHLY = 500_000
DEFAULT_CONFIRM = 20_000           # characters: a run above this asks for confirmation first
USAGE = DATA / "cloud_usage.json"
_lock = threading.Lock()


def tier(voice: str, label: str = "") -> str:
    v = f"{voice} {label}".lower()
    return "hd" if ("_hd" in v or " hd" in v or v.endswith("hd")) else "neural"


def chars_for(texts) -> int:
    """Characters that are actually sent: after the pronunciation list is applied."""
    table = pron.table()
    return sum(len(pron.apply(t, table)[0]) for t in texts if t)


def cost(chars: int, voice: str, label: str = "") -> float:
    return round(chars * PRICE_PER_M[tier(voice, label)] / 1_000_000, 4)


def _month() -> str:
    return time.strftime("%Y-%m")


def _read() -> dict:
    try:
        d = json.loads(USAGE.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def add(chars: int) -> None:
    """Count characters that were sent to the cloud. Called after a request succeeds."""
    if chars <= 0:
        return
    with _lock:
        d = _read()
        m = _month()
        d[m] = int(d.get(m, 0)) + int(chars)
        keep = sorted(d)[-24:]                 # two years is plenty
        USAGE.parent.mkdir(parents=True, exist_ok=True)
        USAGE.write_text(json.dumps({k: d[k] for k in keep}, indent=2), encoding="utf-8")


def month_used() -> int:
    return int(_read().get(_month(), 0))


def confirm_limit() -> int:
    try:
        n = int(settings.prefs().get("cloud_confirm_chars", DEFAULT_CONFIRM))
    except (TypeError, ValueError):
        n = DEFAULT_CONFIRM
    return max(0, n)


def set_confirm_limit(n: int) -> int:
    n = max(0, min(int(n), 5_000_000))
    settings.set_prefs(cloud_confirm_chars=n)
    return n


def plan() -> str:
    """'standard' (S0, pay as you go: billed from the first character) or 'free' (F0: 500,000 neural characters
    a month). Standard is the default, so a cost is never shown as lower than it is."""
    p = settings.prefs().get("azure_plan")
    return p if p in ("standard", "free") else "standard"


def set_plan(p: str) -> str:
    if p not in ("standard", "free"):
        raise ValueError("The plan is 'standard' or 'free'.")
    settings.set_prefs(azure_plan=p)
    return p


def summary(chars: int, voice: str, label: str = "") -> dict:
    used = month_used()
    usd = cost(chars, voice, label)
    t = tier(voice, label)
    free = plan() == "free" and t == "neural"
    free_left = max(0, FREE_MONTHLY - used) if free else 0
    limit = confirm_limit()
    price = f"about ${usd:.2f}" if usd >= 0.01 else "under $0.01"
    if free:
        extra = f"; {free_left:,} of the {FREE_MONTHLY:,} free characters are left this month"
    elif plan() == "free":
        extra = "; HD voices are not in the free tier"
    else:
        extra = "; Standard plan, billed from the first character"
    msg = f"Sends about {chars:,} characters to Azure ({price} at list price{extra})."
    return {"chars": chars, "usd": usd, "tier": t, "plan": plan(), "price_per_million": PRICE_PER_M[t],
            "month_used": used, "free_left": free_left, "confirm_limit": limit,
            "needs_confirm": limit > 0 and chars > limit, "message": msg}


def state() -> dict:
    return {"month": _month(), "month_used": month_used(), "free_monthly": FREE_MONTHLY, "plan": plan(),
            "confirm_limit": confirm_limit(), "prices": PRICE_PER_M}
