"""
ARYOS GROUP — Telegram intake bot (local version)
=============================================================================
Runs on your own PC. No account, no hosting, no installing anything — it uses
only what comes with Python.

    py -3 bot.py

It does two things at once:
  * talks to Telegram, so admins create and update client files with buttons
  * serves http://localhost:8787/status?key=... so the website can read a status

BEFORE THE FIRST RUN
  1. Open bot/token.txt in Notepad
  2. Paste your bot token from @BotFather on the first line, and save
  3. Double-click start-bot.bat  (or run the command above)

The bot and website talk over localhost, so run this on the same computer that
serves the website. Clients check their key on the website, which reads the
status from this bot automatically while it is running.
"""

import json
import os
import random
import re
import shutil
import ssl
import sys
import threading
import time
import urllib.parse
import urllib.request
from datetime import date
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
TOKEN_FILE = os.path.join(HERE, "token.txt")
ENV_FILE = os.path.join(ROOT, ".env")

# --------------------------------------------------------------------------- storage location
#
# Everything the bot writes lives under DATA_DIR. Set DATA_DIR to a mounted
# volume (Railway, Fly, a Render disk) and client files, vacancies,
# applications and their photographs survive a redeploy. Leave it unset and
# the data sits next to the code, which is fine locally but is wiped every
# time a hosted container restarts.
#
# Uploaded images have to be reachable by the browser as well, so when a
# volume is used the app serves /media from there instead of the repo copy.

DATA_DIR = os.environ.get("DATA_DIR", "").strip()
USING_VOLUME = bool(DATA_DIR)

if USING_VOLUME:
    os.makedirs(DATA_DIR, exist_ok=True)
    STORE = DATA_DIR
    MEDIA_ROOT = os.path.join(DATA_DIR, "media")
else:
    STORE = HERE
    MEDIA_ROOT = os.path.join(ROOT, "media")

DB_FILE = os.path.join(STORE, "clients.json")

# Job vacancies are edited from Telegram and read by the website.
JOBS_FILE = os.path.join(STORE, "jobs.json")
SEED_FILE = os.path.join(HERE, "jobs.seed.json")     # ships with the code
MEDIA_DIR = os.path.join(MEDIA_ROOT, "jobs")

# Applications submitted from the website's Apply wizard.
APPS_FILE = os.path.join(STORE, "applications.json")
APPS_MEDIA = os.path.join(MEDIA_ROOT, "applications")

for _d in (MEDIA_DIR, APPS_MEDIA):
    try:
        os.makedirs(_d, exist_ok=True)
    except OSError:
        pass


def load_dotenv_file():
    """Load simple KEY=VALUE entries from the project .env file.

    This avoids requiring python-dotenv and works on Windows, Linux, and hosted servers.
    Existing environment variables always win.
    """
    if not os.path.exists(ENV_FILE):
        return
    try:
        with open(ENV_FILE, "r", encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in ("\"", "'"):
                    value = value[1:-1]
                os.environ.setdefault(key, value)
    except OSError:
        pass


load_dotenv_file()
STATUS_PORT = 8787

# Only these Telegram accounts may use the bot. Add more ids separated by commas.
def read_admin_ids():
    raw = os.environ.get("ADMIN_IDS", "7621546358")
    ids = set()
    for part in raw.split(","):
        part = part.strip()
        if part.isdigit():
            ids.add(int(part))
    return ids

ADMIN_IDS = read_admin_ids()

STATUSES = {
    "review":   ("Under Review", 2),
    "action":   ("Need More Documents", 2),
    "approved": ("Approved", 3),
    "issued":   ("Issued", 4),
}

EDUCATION = ["No formal schooling", "Primary school", "Secondary / high school",
             "Vocational / diploma", "Bachelor's degree", "Master's degree or higher"]

NATIONALITIES = ["Iraq", "Iraq - Kurdistan Region", "Syria", "Iran", "Turkey", "Jordan"]

ROUTES = [
    "Germany - Work Visa (Type D)",
    "Netherlands - GVVA Permit",
    "Belgium - Single Permit",
    "United Kingdom - Skilled Worker",
    "United Kingdom - Health and Care Worker",
    "Poland - Work Permit Type A",
    "Austria - Red-White-Red Card",
    "Sweden - Work Permit",
    "Norway - Skilled Worker Permit",
    "Finland - Residence Permit for Work",
    "Italy - Decreto Flussi",
    "Spain - Work and Residence Permit",
    "Portugal - Work Visa (D1)",
    "Greece - Seasonal Work Visa",
    "USA - H-2B Seasonal",
    "USA - EB-3 Skilled Worker",
    "Canada - LMIA Work Permit",
]

# The interview, in order.
STEPS = [
    {"id": "nameEn",        "kind": "text",   "prompt": "Full name in <b>English</b>?"},
    {"id": "nameKu",        "kind": "text",   "prompt": "Full name in <b>Kurdish or Arabic</b>?", "skip": True},
    {"id": "phone",         "kind": "text",   "prompt": "Phone number?"},
    {"id": "nationality",   "kind": "choice", "prompt": "Nationality?", "options": NATIONALITIES, "other": True},
    {"id": "age",           "kind": "number", "prompt": "Age?", "min": 16, "max": 70},
    {"id": "education",     "kind": "choice", "prompt": "Education?", "options": EDUCATION},
    {"id": "experience",    "kind": "text",   "prompt": "Previous work experience?\n<i>Trade, years, employers, countries.</i>"},
    {"id": "arrested",      "kind": "choice", "prompt": "Has the client been arrested before?", "options": ["No", "Yes"]},
    {"id": "arrestDetails", "kind": "text",   "prompt": "Details of the arrest?\n<i>Year, country, charge, is the case closed.</i>",
                            "only_if": lambda d: d.get("arrested") == "Yes"},
    {"id": "idPhoto",       "kind": "photo",  "prompt": "Send a photo of the <b>ID or passport</b>."},
    {"id": "clientPhoto",   "kind": "photo",  "prompt": "Send a photo of the <b>client</b>."},
    {"id": "route",         "kind": "choice", "prompt": "Application route?", "options": ROUTES, "other": True},
    {"id": "status",        "kind": "status", "prompt": "Starting status?"},
    {"id": "note",          "kind": "text",   "prompt": "Message the client will see under the status?", "skip": True},
]

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # no 0/O/1/I - easy to read aloud

# --------------------------------------------------------------------------- job vocabulary

# Country -> region, used to group the country cards on the website homepage.
COUNTRY_REGION = {
    "Germany": "Europe", "Netherlands": "Europe", "Belgium": "Europe",
    "United Kingdom": "Europe", "Poland": "Europe", "Austria": "Europe",
    "Sweden": "Europe", "Norway": "Europe", "Finland": "Europe",
    "Italy": "Europe", "Spain": "Europe", "Portugal": "Europe",
    "Greece": "Europe", "USA": "North America", "Canada": "North America",
}
JOB_COUNTRIES = list(COUNTRY_REGION)

JOB_CATEGORIES = ["Agriculture & Food", "Cleaning & Facilities", "Construction",
                  "Healthcare", "Hospitality", "Logistics", "Technical & Trades"]

JOB_TYPES = ["Full-time", "Part-time", "Seasonal", "Contract"]

# The vacancy interview, in order. Same engine as the client interview.
JOB_STEPS = [
    {"id": "title",     "kind": "text",   "prompt": "Job <b>title</b>?\n<i>For example: Warehouse Operative</i>"},
    {"id": "country",   "kind": "choice", "prompt": "Which <b>country</b>?", "options": JOB_COUNTRIES, "other": True},
    {"id": "city",      "kind": "text",   "prompt": "Which <b>city</b>?"},
    {"id": "category",  "kind": "choice", "prompt": "<b>Category</b>?", "options": JOB_CATEGORIES, "other": True},
    {"id": "type",      "kind": "choice", "prompt": "Contract <b>type</b>?", "options": JOB_TYPES},
    {"id": "salary",    "kind": "text",   "prompt": "<b>Salary</b> as the client should see it?\n<i>For example: €2,300 – €2,700 / month</i>"},
    {"id": "salaryUsd", "kind": "number", "prompt": "Same salary as a <b>monthly minimum in USD</b>?\n<i>Digits only. Used by the salary filter on the website.</i>",
                        "min": 0, "max": 100000},
    {"id": "hours",     "kind": "text",   "prompt": "<b>Working hours</b>?\n<i>For example: 40 hrs / week · Monday to Friday</i>"},
    {"id": "tags",      "kind": "text",   "prompt": "<b>Benefits</b>, separated by commas?\n<i>For example: Housing arranged, Overtime paid</i>", "skip": True},
    {"id": "desc",      "kind": "text",   "prompt": "<b>Description</b> of the role?"},
    {"id": "photo",     "kind": "photo",  "prompt": "Send a <b>photo for the job card</b>.", "skip": True},
]

# Which fields the edit menu offers, and how each one is re-asked.
JOB_FIELDS = [(s["id"], s["prompt"].split("?")[0].replace("<b>", "").replace("</b>", "")
               .replace("<i>", "").strip()) for s in JOB_STEPS]

_lock = threading.Lock()
_states = {}          # user id -> in-progress interview


# --------------------------------------------------------------------------- token

def read_token():
    """Finds the bot token, or returns "" if there isn't one.

    This deliberately does not exit. The module is imported by app.py, which
    also serves the public website — a missing or mistyped token on a hosted
    deployment must not take the whole site down with it. main() reports the
    problem clearly and the website keeps serving.
    """
    env = (os.environ.get("TELEGRAM_BOT_TOKEN") or os.environ.get("ARYOS_BOT_TOKEN") or "").strip()
    if env:
        return env
    if os.path.exists(TOKEN_FILE):
        with open(TOKEN_FILE, "r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line and not line.startswith("#"):
                    return line
    return ""


TOKEN = read_token()
API = f"https://api.telegram.org/bot{TOKEN}/" if TOKEN else ""


# --------------------------------------------------------------------------- storage

def load_db():
    if not os.path.exists(DB_FILE):
        return {}
    try:
        with open(DB_FILE, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except (json.JSONDecodeError, OSError):
        return {}


def save_db(db):
    tmp = DB_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(db, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, DB_FILE)


def new_key(db):
    while True:
        body = "".join(random.choice(ALPHABET) for _ in range(8))
        key = f"ARY-{body[:4]}-{body[4:]}"
        if key not in db:
            return key


def today():
    return date.today().isoformat()


# --------------------------------------------------------------------------- jobs storage

def load_jobs():
    """Vacancies as a list, newest first.

    On the very first run the file does not exist yet, so the bundled sample
    vacancies are copied in. That way a fresh deployment shows a populated
    website immediately and every sample is editable like any other job.
    """
    if not os.path.exists(JOBS_FILE) and os.path.exists(SEED_FILE):
        try:
            with open(SEED_FILE, "r", encoding="utf-8") as fh:
                seed = json.load(fh)
            save_jobs(seed)
            print(f"  seeded {len(seed)} sample vacancies into {JOBS_FILE}")
        except (json.JSONDecodeError, OSError) as err:
            print(f"  ! could not seed jobs: {err}")

    if not os.path.exists(JOBS_FILE):
        return []
    try:
        with open(JOBS_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def save_jobs(jobs):
    tmp = JOBS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(jobs, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, JOBS_FILE)


def find_job(jobs, job_id):
    for j in jobs:
        if j.get("id") == job_id:
            return j
    return None


def new_job_id(jobs):
    """Sequential ARY-1xxx ids, continuing after the highest one in use."""
    highest = 1000
    for j in jobs:
        m = re.fullmatch(r"ARY-(\d{4})", j.get("id", ""))
        if m:
            highest = max(highest, int(m.group(1)))
    return f"ARY-{highest + 1}"


def posted_label(iso):
    """'today' / '3 days ago' / '2 weeks ago' for the website card."""
    try:
        y, m, d = (int(x) for x in iso.split("-"))
        days = (date.today() - date(y, m, d)).days
    except (ValueError, AttributeError):
        return ""
    if days <= 0:
        return "today"
    if days == 1:
        return "yesterday"
    if days < 14:
        return f"{days} days ago"
    weeks = days // 7
    return "1 week ago" if weeks == 1 else f"{weeks} weeks ago"


def download_photo(file_id, job_id):
    """Pulls a Telegram photo onto disk and returns its path relative to media/.

    Telegram only hands out a file_id; the actual bytes live behind a
    short-lived URL from getFile. We fetch once and store the file next to the
    website so the browser loads it directly with no round trip to Telegram.
    The file_id is kept in the record too, so a wiped disk can be re-synced.
    """
    info = api("getFile", {"file_id": file_id}, timeout=30)
    if not info or not info.get("ok"):
        return ""

    remote = info["result"].get("file_path") or ""
    ext = os.path.splitext(remote)[1].lower() or ".jpg"
    if ext not in (".jpg", ".jpeg", ".png", ".webp"):
        ext = ".jpg"

    os.makedirs(MEDIA_DIR, exist_ok=True)
    name = f"{job_id}{ext}"
    dest = os.path.join(MEDIA_DIR, name)
    url = f"https://api.telegram.org/file/bot{TOKEN}/{remote}"

    try:
        ctx = ssl.create_default_context()
        with urllib.request.urlopen(url, timeout=60, context=ctx) as res, \
                open(dest + ".tmp", "wb") as out:
            shutil.copyfileobj(res, out)
        os.replace(dest + ".tmp", dest)
    except Exception as err:
        print(f"  ! photo download failed for {job_id}: {err}")
        return ""

    # Drop any older image for this job that used a different extension.
    for other in (".jpg", ".jpeg", ".png", ".webp"):
        if other != ext:
            stale = os.path.join(MEDIA_DIR, f"{job_id}{other}")
            if os.path.exists(stale):
                try:
                    os.remove(stale)
                except OSError:
                    pass

    return f"jobs/{name}"


# --------------------------------------------------------------------------- applications

APP_FIELDS = [
    ("fullName",       "Full name"),
    ("phone",          "Phone"),
    ("age",            "Age"),
    ("gender",         "Gender"),
    ("nationality",    "Nationality"),
    ("maritalStatus",  "Marital status"),
    ("familyMembers",  "Family members"),
    ("education",      "Education"),
    ("currentJob",     "Current job"),
    ("experience",     "Work experience"),
    ("skills",         "Skills"),
    ("languages",      "Languages"),
    ("criminalRecord", "Arrested / convicted"),
    ("criminalDetails", "Case details"),
]

APP_PHOTOS = [("selfie", "Selfie"), ("idFront", "National ID — front"),
              ("idBack", "National ID — back")]

# Simple in-memory throttle: at most 5 applications per IP per hour. Enough to
# stop a script hammering the endpoint without blocking a shared office wifi.
_app_hits = {}
_app_lock = threading.Lock()


def rate_limited(ip, limit=5, window=3600):
    now = time.time()
    with _app_lock:
        hits = [t for t in _app_hits.get(ip, []) if now - t < window]
        if len(hits) >= limit:
            _app_hits[ip] = hits
            return True
        hits.append(now)
        _app_hits[ip] = hits
    return False


def load_apps():
    if not os.path.exists(APPS_FILE):
        return []
    try:
        with open(APPS_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def save_apps(apps):
    tmp = APPS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(apps, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, APPS_FILE)


def new_app_id(apps):
    highest = 0
    for a in apps:
        m = re.fullmatch(r"APP-(\d+)", a.get("id", ""))
        if m:
            highest = max(highest, int(m.group(1)))
    return f"APP-{highest + 1:04d}"


def save_data_url(data_url, app_id, slot):
    """Writes a base64 data URL from the browser to media/applications/.

    Returns the path relative to media/, or "" if the payload is not a plain
    image data URL. Anything that is not image/jpeg|png|webp is rejected
    outright rather than trusted.
    """
    import base64

    m = re.match(r"^data:image/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$",
                 data_url or "", re.I)
    if not m:
        return ""

    ext = {"jpeg": ".jpg", "jpg": ".jpg", "png": ".png", "webp": ".webp"}[m.group(1).lower()]
    try:
        raw = base64.b64decode(m.group(2), validate=False)
    except Exception:
        return ""

    if len(raw) > 8 * 1024 * 1024:          # 8 MB ceiling per image
        return ""

    os.makedirs(APPS_MEDIA, exist_ok=True)
    name = f"{app_id}-{slot}{ext}"
    with open(os.path.join(APPS_MEDIA, name), "wb") as fh:
        fh.write(raw)
    return f"applications/{name}"


def application_text(a):
    ans = a.get("answers", {})
    out = ["\U0001F4E5 <b>NEW APPLICATION</b>", rule()]

    if a.get("jobTitle"):
        out.append(f"\U0001F4BC <b>{esc(a['jobTitle'])}</b>")
        out.append(f"📍 {esc(a.get('jobCity'))}, {esc(a.get('jobCountry'))}"
                   f"   ·   <code>{esc(a.get('jobId'))}</code>")
    else:
        out.append("\U0001F4BC <i>Open application (no specific job)</i>")
    out.append(rule())

    for key, label in APP_FIELDS:
        v = ans.get(key)
        if v in (None, "", []):
            continue
        if isinstance(v, list):
            v = ", ".join(str(x) for x in v)
        if key == "criminalRecord":
            v = ("⚠️ Yes" if str(v).lower() == "yes" else "No")
        if key in ("experience", "skills", "criminalDetails"):
            out.append(f"\n<b>{label}</b>\n{esc(v)}")
        else:
            out.append(f"<b>{label}:</b> {esc(v)}")

    out += [rule()]
    if a.get("consent"):
        out.append(f"✅ Accepted the terms of use — {esc(a.get('consentAt', '')[:19].replace('T', ' '))} UTC")
    else:
        out.append("⚠️ <b>No record of the terms being accepted</b>")
    out.append(f"Reference <code>{a['id']}</code> · received {a.get('received', '')}")
    return "\n".join(out)


def notify_admins(app):
    """Sends the application and its photos to every admin."""
    text = application_text(app)
    keyboard = [[{"text": "\U0001F5C2  Create client file", "callback_data": f"aconv:{app['id']}"}],
                [{"text": "\U0001F4E5  All applications", "callback_data": "alist:0"}]]

    for admin in ADMIN_IDS:
        try:
            send(admin, text, keyboard)
            for slot, label in APP_PHOTOS:
                rel = app.get("photos", {}).get(slot)
                if not rel:
                    continue
                path = os.path.join(MEDIA_ROOT, rel)
                if os.path.exists(path):
                    send_photo_file(admin, path, f"{label} — {app['id']}")
        except Exception as err:
            print(f"  ! could not notify admin {admin}: {err}")


def send_photo_file(chat_id, path, caption):
    """Uploads a local file to Telegram as multipart/form-data."""
    boundary = "----aryos" + "".join(random.choice(ALPHABET) for _ in range(16))
    name = os.path.basename(path)
    with open(path, "rb") as fh:
        blob = fh.read()

    parts = []
    for key, value in (("chat_id", str(chat_id)), ("caption", caption)):
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n"
            .encode("utf-8"))
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"{name}\"\r\n"
        f"Content-Type: image/jpeg\r\n\r\n".encode("utf-8"))
    parts.append(blob)
    parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)

    req = urllib.request.Request(
        API + "sendPhoto", data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}",
                 "Content-Length": str(len(body))})
    try:
        ctx = ssl.create_default_context()
        with urllib.request.urlopen(req, timeout=90, context=ctx) as res:
            return json.loads(res.read().decode("utf-8"))
    except Exception as err:
        print(f"  ! photo upload failed ({name}): {err}")
        return None


def store_application(payload, ip=""):
    """Validates and files an application. Returns the stored record."""
    ans = payload.get("answers") or {}
    if not isinstance(ans, dict):
        raise ValueError("bad answers")

    name = str(ans.get("fullName") or "").strip()
    phone = str(ans.get("phone") or "").strip()
    if len(name) < 3 or len(re.sub(r"\D", "", phone)) < 7:
        raise ValueError("missing name or phone")

    with _lock:
        apps = load_apps()
        app_id = new_app_id(apps)

    clean = {}
    for key, _ in APP_FIELDS:
        v = ans.get(key)
        if isinstance(v, list):
            clean[key] = [str(x)[:80] for x in v][:20]
        elif v is not None:
            clean[key] = str(v)[:2000]

    photos = {}
    for slot, _ in APP_PHOTOS:
        rel = save_data_url(ans.get(slot), app_id, slot)
        if rel:
            photos[slot] = rel

    record = {
        "id": app_id,
        "consent": payload.get("consent") is True,
        "consentAt": str(payload.get("consentAt") or "")[:40],
        "jobId": str(payload.get("jobId") or "")[:40],
        "jobTitle": str(payload.get("jobTitle") or "")[:120],
        "jobCountry": str(payload.get("jobCountry") or "")[:60],
        "jobCity": str(payload.get("jobCity") or "")[:60],
        "answers": clean,
        "photos": photos,
        "received": today(),
        "ip": ip,
        "converted": False,
    }

    with _lock:
        apps = load_apps()
        apps.insert(0, record)
        save_apps(apps)

    return record


def resync_photos():
    """Re-downloads any job image missing from disk. Returns (fixed, failed)."""
    jobs = load_jobs()
    fixed = failed = 0
    for j in jobs:
        fid = j.get("photoFileId")
        if not fid:
            continue
        rel = j.get("photo") or ""
        on_disk = rel and os.path.exists(os.path.join(MEDIA_ROOT, rel))
        if on_disk:
            continue
        path = download_photo(fid, j["id"])
        if path:
            j["photo"] = path
            fixed += 1
        else:
            failed += 1
    if fixed:
        with _lock:
            save_jobs(jobs)
    return fixed, failed


# --------------------------------------------------------------------------- telegram

def api(method, payload, timeout=70):
    """Returns Telegram's reply as a dict, or None if the network failed.

    The difference matters: a dict with ok=false means Telegram answered and
    rejected us (bad token), while None means we never reached Telegram at all
    (no internet, or the connection is being filtered).
    """
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(API + method, data=data,
                                 headers={"Content-Type": "application/json"})
    try:
        ctx = ssl.create_default_context()
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as err:          # Telegram answered with an error
        try:
            return json.loads(err.read().decode("utf-8"))
        except Exception:
            return {"ok": False, "description": f"HTTP {err.code}"}
    except Exception as err:                       # never got there
        print(f"  ! {method} failed: {err}")
        return None


def send(chat_id, text, keyboard=None):
    payload = {"chat_id": chat_id, "text": text, "parse_mode": "HTML",
               "disable_web_page_preview": True}
    if keyboard:
        payload["reply_markup"] = {"inline_keyboard": keyboard}
    return api("sendMessage", payload)


def edit(chat_id, message_id, text, keyboard=None):
    """Replaces an existing message instead of sending another one.

    Used for anything the admin navigates through repeatedly (the menu, the
    client list) so a long session does not turn into a wall of duplicates.
    Falls back to a normal send if Telegram refuses the edit.
    """
    payload = {"chat_id": chat_id, "message_id": message_id, "text": text,
               "parse_mode": "HTML", "disable_web_page_preview": True}
    payload["reply_markup"] = {"inline_keyboard": keyboard or []}
    res = api("editMessageText", payload)
    if res is None:
        return send(chat_id, text, keyboard)
    if not res.get("ok"):
        # Tapping Refresh when nothing has changed is not an error — Telegram
        # simply refuses the no-op edit. Re-sending would duplicate the screen.
        if "not modified" in (res.get("description") or "").lower():
            return res
        return send(chat_id, text, keyboard)
    return res


def typing(chat_id, action="typing"):
    """Shows "Aryos Group is typing…" so a slow step never looks frozen."""
    api("sendChatAction", {"chat_id": chat_id, "action": action}, timeout=10)


def esc(value):
    return (str(value if value is not None else "")
            .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))


# --------------------------------------------------------------------------- display

STATUS_ICON = {"review": "\U0001F7E1", "action": "\U0001F534",
               "approved": "\U0001F7E2", "issued": "\U0001F535"}

BAR_FULL = "▰"
BAR_EMPTY = "▱"


def progress_bar(done, total, width=10):
    """A text progress bar, e.g. ▰▰▰▰▱▱▱▱▱▱  4/14."""
    total = max(total, 1)
    filled = int(round(width * min(done, total) / total))
    return f"{BAR_FULL * filled}{BAR_EMPTY * (width - filled)}  {min(done, total)}/{total}"


def status_label(code, fallback="?"):
    name = STATUSES.get(code, (None, 0))[0] or fallback
    icon = STATUS_ICON.get(code, "⚪")
    return f"{icon} {name}"


def rule():
    return "─────────────────"


def chunk(buttons, per_row=2):
    """Lays inline buttons out in rows so tall option lists stay readable."""
    return [buttons[i:i + per_row] for i in range(0, len(buttons), per_row)]


# --------------------------------------------------------------------------- screens

MENU = [[{"text": "➕  New client file", "callback_data": "new"},
         {"text": "\U0001F4CB  Client list", "callback_data": "list:0"}],
        [{"text": "➕  New vacancy", "callback_data": "jnew"},
         {"text": "\U0001F4BC  Vacancies", "callback_data": "jlist:0"}],
        [{"text": "\U0001F4E5  Applications", "callback_data": "alist:0"}],
        [{"text": "\U0001F504  Refresh", "callback_data": "menu"}]]

BACK = [[{"text": "⬅  Menu", "callback_data": "menu"}]]


def menu_text():
    db = load_db()
    total = len(db)
    counts = {}
    for c in db.values():
        counts[c.get("status")] = counts.get(c.get("status"), 0) + 1

    jobs = load_jobs()
    live = sum(1 for j in jobs if j.get("published"))

    lines = [
        "\U0001F5C2 <b>ARYOS GROUP</b>",
        "<i>Control panel</i>",
        rule(),
        "\U0001F4CB <b>CLIENT FILES</b>",
    ]
    if total:
        lines.append(f"   <b>{total}</b> file{'s' if total != 1 else ''} on record")
        for code in STATUSES:
            n = counts.get(code, 0)
            if n:
                lines.append(f"   {status_label(code)} — <b>{n}</b>")
    else:
        lines.append("   No files yet.")

    lines += ["", "\U0001F4BC <b>VACANCIES</b>",
              f"   🟢 <b>{live}</b> live on the website"]
    if len(jobs) - live:
        lines.append(f"   ⚪ <b>{len(jobs) - live}</b> draft")
    if not jobs:
        lines.append("   None yet.")

    apps = load_apps()
    new = sum(1 for a in apps if not a.get("converted"))
    lines += ["", "\U0001F4E5 <b>APPLICATIONS</b>"]
    if new:
        lines.append(f"   🆕 <b>{new}</b> waiting for review")
    if apps and len(apps) - new:
        lines.append(f"   ✅ <b>{len(apps) - new}</b> converted to client files")
    if not apps:
        lines.append("   None yet.")

    lines += [rule(), "Choose an action:"]
    return "\n".join(lines)


def main_menu(chat_id, title=None, message_id=None):
    text = title or menu_text()
    if message_id:
        edit(chat_id, message_id, text, MENU)
    else:
        send(chat_id, text, MENU)


# --------------------------------------------------------------------------- interview engine
#
# One engine drives three things: creating a client file, creating a vacancy,
# and re-asking a single field when a vacancy is edited. A state carries the
# step list it is walking, so the functions below never need to know which.

FLOWS = {
    "client": {"steps": STEPS,     "title": "\U0001F4DD <b>New client file</b>"},
    "job":    {"steps": JOB_STEPS, "title": "\U0001F4BC <b>New vacancy</b>"},
}


def flow_steps(state):
    """The step list this state is walking — a single field when editing."""
    if state.get("one"):
        return [state["one"]]
    return FLOWS[state.get("flow", "client")]["steps"]


def flow_title(state):
    if state.get("one"):
        return f"✏️ <b>Editing {esc(state.get('editing', ''))}</b>"
    return FLOWS[state.get("flow", "client")]["title"]


# The interview keyboard always ends with the same navigation row, so the admin
# is never stuck mid-file with no way out.
def nav_row(state, step):
    row = []
    if state["i"] > 0:
        row.append({"text": "⬅  Back", "callback_data": "back"})
    if step.get("skip"):
        row.append({"text": "⏭  Skip", "callback_data": "pick:__skip"})
    row.append({"text": "✖  Cancel", "callback_data": "cancel"})
    return row


def ask(chat_id, state):
    steps = flow_steps(state)
    step = steps[state["i"]]
    typing(chat_id, "upload_photo" if step["kind"] == "photo" else "typing")

    header = flow_title(state) + "\n"
    if len(steps) > 1:
        header += f"<code>{progress_bar(state['i'], len(steps))}</code>\n"
    header += f"{rule()}\n"

    keyboard = []

    if step["kind"] == "choice":
        buttons = [{"text": o, "callback_data": f"pick:{o}"[:64]} for o in step["options"]]
        # Short labels sit two per row; long ones get a row each.
        per_row = 2 if max(len(o) for o in step["options"]) <= 22 else 1
        keyboard = chunk(buttons, per_row)
        if step.get("other"):
            keyboard.append([{"text": "✏️  Other — type it", "callback_data": "pick:__other"}])
    elif step["kind"] == "status":
        keyboard = chunk([{"text": status_label(c), "callback_data": f"pick:{c}"}
                          for c in STATUSES], 2)
    elif step["kind"] == "photo":
        header += "<i>Send the image as a photo or a file.</i>\n"

    keyboard.append(nav_row(state, step))
    send(chat_id, header + step["prompt"], keyboard)


def tick(value):
    return "✅" if value else "⬜"


def summary(d):
    out = ["\U0001F50E <b>CHECK THE FILE</b>", rule()]

    out.append(f"👤 <b>{esc(d.get('nameEn') or '(no name)')}</b>")
    if d.get("nameKu"):
        out.append(f"     <i>{esc(d['nameKu'])}</i>")

    out += [
        "",
        f"📞 Phone: <b>{esc(d.get('phone'))}</b>",
        f"🌍 Nationality: {esc(d.get('nationality'))}",
        f"🎂 Age: {esc(d.get('age'))}",
        f"🎓 Education: {esc(d.get('education'))}",
        "",
        "🛠 <b>Experience</b>",
        esc(d.get("experience")),
        "",
        f"⚖️ Arrested before: <b>{esc(d.get('arrested'))}</b>",
    ]
    if d.get("arrestDetails"):
        out.append(f"     {esc(d['arrestDetails'])}")

    out += [
        "",
        f"✈️ Route: {esc(d.get('route'))}",
        f"📌 Status: {status_label(d.get('status'))}",
    ]
    if d.get("note"):
        out.append(f"💬 Note: {esc(d['note'])}")

    out += [
        rule(),
        f"{tick(d.get('idPhoto'))} ID / passport     {tick(d.get('clientPhoto'))} Client photo",
    ]
    return "\n".join(out)


def next_index(state, start):
    """First step at or after `start` whose only_if condition still holds."""
    steps = flow_steps(state)
    i = start
    while i < len(steps):
        step = steps[i]
        if "only_if" in step and not step["only_if"](state["data"]):
            i += 1
            continue
        return i
    return len(steps)


def prev_index(state, start):
    """Nearest earlier step that was actually asked."""
    steps = flow_steps(state)
    i = start - 1
    while i >= 0:
        step = steps[i]
        if "only_if" in step and not step["only_if"](state["data"]):
            i -= 1
            continue
        return i
    return 0


def confirm_screen(chat_id, state):
    if state.get("flow") == "job":
        send(chat_id,
             job_summary(state["data"]) + "\n\n<b>Publish this vacancy?</b>",
             [[{"text": "✅  Publish now", "callback_data": "jsave:1"}],
              [{"text": "\U0001F4DD  Save as draft", "callback_data": "jsave:0"}],
              [{"text": "⬅  Change last answer", "callback_data": "back"}],
              [{"text": "🗑  Discard", "callback_data": "cancel"}]])
        return

    send(chat_id,
         summary(state["data"]) + "\n\n<b>Save this file?</b>",
         [[{"text": "✅  Save and create key", "callback_data": "save"}],
          [{"text": "⬅  Change last answer", "callback_data": "back"}],
          [{"text": "🗑  Discard", "callback_data": "cancel"}]])


def advance(chat_id, user_id, state):
    steps = flow_steps(state)
    state["i"] = next_index(state, state["i"] + 1)

    if state["i"] < len(steps):
        ask(chat_id, state)
        return

    # Editing a single field commits straight away — there is nothing to review.
    if state.get("one"):
        commit_field(chat_id, user_id, state)
        return

    typing(chat_id)
    confirm_screen(chat_id, state)


def go_back(chat_id, user_id, state):
    """Steps one question backwards and clears that answer so it is re-asked.

    From the confirmation screen (state["i"] == len(steps)) this lands on the
    last question that was actually asked, skipping any conditional step whose
    condition no longer holds.
    """
    steps = flow_steps(state)
    state["i"] = prev_index(state, min(state["i"], len(steps)))
    state["data"].pop(steps[state["i"]]["id"], None)
    ask(chat_id, state)


def save_client(chat_id, user_id):
    state = _states.get(user_id)
    if not state:
        send(chat_id, "Nothing to save.", BACK)
        return

    with _lock:
        db = load_db()
        key = new_key(db)
        record = dict(state["data"])
        record.update({"key": key, "created": today(), "updated": today(), "by": user_id})
        db[key] = record
        save_db(db)

    _states.pop(user_id, None)
    typing(chat_id)
    send(chat_id,
         "🎉 <b>FILE CREATED</b>\n"
         f"{rule()}\n"
         "Visa key for the client:\n\n"
         f"<code>{key}</code>\n\n"
         "Tap the key to copy it. The client enters it on the website to see "
         "their status.")
    show_client(chat_id, key)


# --------------------------------------------------------------------------- vacancy screens

def split_tags(raw):
    """'Housing arranged, Overtime paid' -> ['Housing arranged', 'Overtime paid']"""
    if isinstance(raw, list):
        return [t for t in raw if t]
    return [t.strip() for t in str(raw or "").replace(";", ",").split(",") if t.strip()]


def job_summary(d, heading="\U0001F50E <b>CHECK THE VACANCY</b>"):
    tags = split_tags(d.get("tags"))
    out = [heading, rule(),
           f"💼 <b>{esc(d.get('title') or '(no title)')}</b>",
           f"📍 {esc(d.get('city'))}, {esc(d.get('country'))}",
           ""]
    out += [
        f"🏷 Category: {esc(d.get('category'))}",
        f"📄 Type: {esc(d.get('type'))}",
        f"💶 Salary: <b>{esc(d.get('salary'))}</b>",
        f"🔢 Filter value: {esc(d.get('salaryUsd'))} USD / month",
        f"🕒 Hours: {esc(d.get('hours'))}",
    ]
    if tags:
        out += ["", "✅ " + "\n✅ ".join(esc(t) for t in tags)]
    out += ["", "📝 <b>Description</b>", esc(d.get("desc"))]
    out += [rule(), f"{tick(d.get('photo') or d.get('photoFileId'))} Job photo"]
    return "\n".join(out)


def job_state_to_record(d, jobs, job_id=None):
    """Turns interview answers into the record shape the website consumes."""
    country = (d.get("country") or "").strip()
    return {
        "id": job_id or new_job_id(jobs),
        "title": (d.get("title") or "").strip(),
        "country": country,
        "city": (d.get("city") or "").strip(),
        "region": COUNTRY_REGION.get(country, "Other"),
        "category": (d.get("category") or "").strip(),
        "salary": (d.get("salary") or "").strip(),
        "salaryUsd": int(d.get("salaryUsd") or 0),
        "hours": (d.get("hours") or "").strip(),
        "type": (d.get("type") or "Full-time").strip(),
        "tags": split_tags(d.get("tags")),
        "desc": (d.get("desc") or "").strip(),
        "photo": "",
        "photoFileId": d.get("photo") or "",
        "published": True,
        "created": today(),
        "updated": today(),
    }


def save_job(chat_id, user_id, publish=True):
    state = _states.get(user_id)
    if not state or state.get("flow") != "job":
        send(chat_id, "Nothing to save.", BACK)
        return

    with _lock:
        jobs = load_jobs()
        record = job_state_to_record(state["data"], jobs)
        record["published"] = bool(publish)
        jobs.insert(0, record)
        save_jobs(jobs)

    _states.pop(user_id, None)

    # The photo arrives as a Telegram file_id; pull the bytes onto disk so the
    # website can serve the image itself.
    if record["photoFileId"]:
        typing(chat_id, "upload_photo")
        path = download_photo(record["photoFileId"], record["id"])
        if path:
            with _lock:
                jobs = load_jobs()
                target = find_job(jobs, record["id"])
                if target:
                    target["photo"] = path
                    save_jobs(jobs)

    typing(chat_id)
    send(chat_id,
         ("🎉 <b>VACANCY PUBLISHED</b>" if publish else "\U0001F4DD <b>DRAFT SAVED</b>") +
         f"\n{rule()}\n"
         f"<b>{esc(record['title'])}</b> — {esc(record['city'])}, {esc(record['country'])}\n"
         f"Reference: <code>{record['id']}</code>\n\n" +
         ("<i>It is live on the website now.</i>" if publish
          else "<i>Hidden from the website until you publish it.</i>"))
    show_job(chat_id, record["id"])


def list_jobs_screen(chat_id, page=0, message_id=None, only=None):
    jobs = load_jobs()
    if only == "draft":
        jobs = [j for j in jobs if not j.get("published")]
    elif only == "live":
        jobs = [j for j in jobs if j.get("published")]

    if not jobs:
        text = ("\U0001F4BC <b>Vacancies</b>\n" + rule() +
                "\nNothing here yet.\n\nUse ➕ New vacancy to add one.")
        rows = [[{"text": "➕  New vacancy", "callback_data": "jnew"}],
                [{"text": "\U0001F4BC  All vacancies", "callback_data": "jlist:0"}]] + BACK
        if message_id:
            edit(chat_id, message_id, text, rows)
        else:
            send(chat_id, text, rows)
        return

    per_page = 6
    pages = (len(jobs) + per_page - 1) // per_page
    page = max(0, min(page, pages - 1))
    window = jobs[page * per_page:(page + 1) * per_page]

    rows = []
    for j in window:
        mark = "🟢" if j.get("published") else "⚪"
        cam = "📷" if j.get("photo") or j.get("photoFileId") else "　"
        label = f"{mark}{cam} {j.get('title', '?')[:26]} · {j.get('country', '')[:12]}"
        rows.append([{"text": label, "callback_data": f"jopen:{j['id']}"}])

    nav = []
    if page > 0:
        nav.append({"text": "◀  Previous", "callback_data": f"jlist:{page - 1}"})
    if page < pages - 1:
        nav.append({"text": "Next  ▶", "callback_data": f"jlist:{page + 1}"})
    if nav:
        rows.append(nav)

    rows.append([{"text": "➕  New", "callback_data": "jnew"},
                 {"text": "⬅  Menu", "callback_data": "menu"}])

    live = sum(1 for j in load_jobs() if j.get("published"))
    total = len(load_jobs())
    text = ("\U0001F4BC <b>Vacancies</b>\n"
            f"{rule()}\n"
            f"🟢 {live} live · ⚪ {total - live} draft · page {page + 1} of {pages}\n"
            "<i>📷 marks a job that has a photo. Tap one to edit it.</i>")

    if message_id:
        edit(chat_id, message_id, text, rows)
    else:
        send(chat_id, text, rows)


def show_job(chat_id, job_id, message_id=None):
    j = find_job(load_jobs(), job_id)
    if not j:
        send(chat_id, "⚠️ That vacancy no longer exists.",
             [[{"text": "\U0001F4BC  Vacancies", "callback_data": "jlist:0"}]])
        return

    state = "🟢 Live on the website" if j.get("published") else "⚪ Draft — hidden"
    text = job_summary(j, f"\U0001F4BC <b>{esc(j.get('title'))}</b>")
    text += (f"\n{rule()}\n{state}\n"
             f"<code>{j['id']}</code> · updated {j.get('updated', '?')}")

    rows = [
        [{"text": "✏️  Edit a field", "callback_data": f"jedit:{job_id}"},
         {"text": "🖼  Photo", "callback_data": f"jphoto:{job_id}"}],
        [{"text": "⚪  Unpublish" if j.get("published") else "🟢  Publish",
          "callback_data": f"jpub:{job_id}"},
         {"text": "⧉  Duplicate", "callback_data": f"jdup:{job_id}"}],
        [{"text": "🗑  Delete", "callback_data": f"jdel:{job_id}"}],
        [{"text": "\U0001F4BC  Vacancies", "callback_data": "jlist:0"},
         {"text": "⬅  Menu", "callback_data": "menu"}],
    ]

    if message_id:
        edit(chat_id, message_id, text, rows)
    else:
        send(chat_id, text, rows)


def edit_menu(chat_id, job_id, message_id=None):
    j = find_job(load_jobs(), job_id)
    if not j:
        send(chat_id, "⚠️ That vacancy no longer exists.", BACK)
        return

    def preview(field):
        value = j.get(field)
        if field == "tags":
            value = ", ".join(split_tags(value))
        text = str(value or "—")
        return text[:22] + ("…" if len(text) > 22 else "")

    labels = {
        "title": "Title", "country": "Country", "city": "City",
        "category": "Category", "type": "Type", "salary": "Salary",
        "salaryUsd": "Filter value", "hours": "Hours", "tags": "Benefits",
        "desc": "Description", "photo": "Photo",
    }

    rows = []
    for step in JOB_STEPS:
        f = step["id"]
        if f == "photo":
            continue
        rows.append([{"text": f"{labels[f]}: {preview(f)}",
                      "callback_data": f"jset:{job_id}:{f}"}])

    rows.append([{"text": "🖼  Replace photo", "callback_data": f"jphoto:{job_id}"}])
    rows.append([{"text": "⬅  Back to vacancy", "callback_data": f"jopen:{job_id}"}])

    text = (f"✏️ <b>Edit {esc(j.get('title'))}</b>\n{rule()}\n"
            "Tap the field you want to change. The current value is shown "
            "next to each one.")

    if message_id:
        edit(chat_id, message_id, text, rows)
    else:
        send(chat_id, text, rows)


def commit_field(chat_id, user_id, state):
    """Writes a single edited field back to the vacancy and returns to it."""
    job_id = state.get("jobId")
    field = state["one"]["id"]
    value = state["data"].get(field)

    _states.pop(user_id, None)

    with _lock:
        jobs = load_jobs()
        j = find_job(jobs, job_id)
        if not j:
            send(chat_id, "⚠️ That vacancy no longer exists.", BACK)
            return

        if field == "tags":
            j["tags"] = split_tags(value)
        elif field == "salaryUsd":
            j["salaryUsd"] = int(value or 0)
        elif field == "photo":
            j["photoFileId"] = value or ""
        elif field == "country":
            j["country"] = (value or "").strip()
            j["region"] = COUNTRY_REGION.get(j["country"], "Other")
        else:
            j[field] = (value or "").strip()

        j["updated"] = today()
        save_jobs(jobs)

    if field == "photo" and value:
        typing(chat_id, "upload_photo")
        path = download_photo(value, job_id)
        with _lock:
            jobs = load_jobs()
            target = find_job(jobs, job_id)
            if target:
                target["photo"] = path
                save_jobs(jobs)
        send(chat_id, "🖼 Photo updated." if path else
             "⚠️ Saved, but the image could not be downloaded. Try /resync.")
    else:
        send(chat_id, f"✅ <b>{esc(field)}</b> updated.")

    show_job(chat_id, job_id)


# --------------------------------------------------------------------------- application screens

def list_apps_screen(chat_id, page=0, message_id=None):
    apps = load_apps()
    if not apps:
        text = ("\U0001F4E5 <b>Applications</b>\n" + rule() +
                "\nNothing yet.\n\n<i>Applications arrive here automatically when "
                "someone applies on the website.</i>")
        if message_id:
            edit(chat_id, message_id, text, BACK)
        else:
            send(chat_id, text, BACK)
        return

    per_page = 8
    pages = (len(apps) + per_page - 1) // per_page
    page = max(0, min(page, pages - 1))
    window = apps[page * per_page:(page + 1) * per_page]

    rows = []
    for a in window:
        mark = "✅" if a.get("converted") else "🆕"
        name = a.get("answers", {}).get("fullName", a["id"])
        job = a.get("jobTitle", "")[:16]
        rows.append([{"text": f"{mark} {name[:22]}" + (f" · {job}" if job else ""),
                      "callback_data": f"aopen:{a['id']}"}])

    nav = []
    if page > 0:
        nav.append({"text": "◀  Previous", "callback_data": f"alist:{page - 1}"})
    if page < pages - 1:
        nav.append({"text": "Next  ▶", "callback_data": f"alist:{page + 1}"})
    if nav:
        rows.append(nav)
    rows.append([{"text": "⬅  Menu", "callback_data": "menu"}])

    new = sum(1 for a in apps if not a.get("converted"))
    text = ("\U0001F4E5 <b>Applications</b>\n"
            f"{rule()}\n"
            f"🆕 {new} new · ✅ {len(apps) - new} converted · page {page + 1} of {pages}")

    if message_id:
        edit(chat_id, message_id, text, rows)
    else:
        send(chat_id, text, rows)


def find_app(apps, app_id):
    for a in apps:
        if a.get("id") == app_id:
            return a
    return None


def show_app(chat_id, app_id, with_photos=True):
    a = find_app(load_apps(), app_id)
    if not a:
        send(chat_id, "⚠️ That application no longer exists.", BACK)
        return

    typing(chat_id)
    text = application_text(a)
    if a.get("converted"):
        text += f"\n\n✅ <i>Already converted to client file {esc(a.get('clientKey', ''))}</i>"

    rows = []
    if not a.get("converted"):
        rows.append([{"text": "\U0001F5C2  Create client file", "callback_data": f"aconv:{app_id}"}])
    rows.append([{"text": "🗑  Delete", "callback_data": f"adel:{app_id}"}])
    rows.append([{"text": "\U0001F4E5  Applications", "callback_data": "alist:0"},
                 {"text": "⬅  Menu", "callback_data": "menu"}])

    send(chat_id, text, rows)

    if with_photos:
        for slot, label in APP_PHOTOS:
            rel = a.get("photos", {}).get(slot)
            if not rel:
                continue
            path = os.path.join(MEDIA_ROOT, rel)
            if os.path.exists(path):
                typing(chat_id, "upload_photo")
                send_photo_file(chat_id, path, f"{label} — {app_id}")


def convert_app(chat_id, user_id, app_id):
    """Turns an application into a client file with a visa key, in one tap."""
    with _lock:
        apps = load_apps()
        a = find_app(apps, app_id)
        if not a:
            send(chat_id, "⚠️ That application no longer exists.", BACK)
            return
        if a.get("converted"):
            send(chat_id, f"Already converted — key <code>{esc(a.get('clientKey', ''))}</code>.")
            show_client(chat_id, a.get("clientKey", ""))
            return

        ans = a.get("answers", {})
        db = load_db()
        key = new_key(db)

        langs = ans.get("languages")
        if isinstance(langs, list):
            langs = ", ".join(langs)

        experience = ans.get("experience", "")
        if ans.get("skills"):
            experience += f"\n\nSkills: {ans['skills']}"
        if langs:
            experience += f"\nLanguages: {langs}"
        if ans.get("currentJob"):
            experience += f"\nCurrent job: {ans['currentJob']}"

        db[key] = {
            "key": key,
            "nameEn": ans.get("fullName", ""),
            "phone": ans.get("phone", ""),
            "nationality": ans.get("nationality", ""),
            "age": ans.get("age", ""),
            "education": ans.get("education", ""),
            "experience": experience.strip(),
            "arrested": ans.get("criminalRecord", "No"),
            "arrestDetails": ans.get("criminalDetails", ""),
            "route": a.get("jobCountry", ""),
            "status": "review",
            "note": (f"Application received for {a.get('jobTitle')}."
                     if a.get("jobTitle") else "Application received."),
            "created": today(),
            "updated": today(),
            "by": user_id,
            "fromApplication": app_id,
        }
        save_db(db)

        a["converted"] = True
        a["clientKey"] = key
        save_apps(apps)

    send(chat_id,
         "\U0001F5C2 <b>CLIENT FILE CREATED</b>\n"
         f"{rule()}\n"
         f"From application <code>{app_id}</code>\n\n"
         f"Visa key for the client:\n<code>{key}</code>\n\n"
         "<i>Send them this key so they can track their status on the website. "
         "The ID photos stay on the application.</i>")
    show_client(chat_id, key)


def list_clients(chat_id, page=0, message_id=None):
    db = load_db()
    clients = sorted(db.values(), key=lambda c: c.get("updated", c.get("created", "")),
                     reverse=True)
    if not clients:
        text = ("\U0001F4CB <b>Client files</b>\n" + rule() +
                "\nNo files yet.\n\nUse ➕ New client file to add the first one.")
        rows = [[{"text": "➕  New client file", "callback_data": "new"}]] + BACK
        edit(chat_id, message_id, text, rows) if message_id else send(chat_id, text, rows)
        return

    per_page = 8
    pages = (len(clients) + per_page - 1) // per_page
    page = max(0, min(page, pages - 1))
    window = clients[page * per_page:(page + 1) * per_page]

    rows = []
    for c in window:
        icon = STATUS_ICON.get(c.get("status"), "⚪")
        name = c.get("nameEn") or c["key"]
        rows.append([{"text": f"{icon}  {name[:34]}", "callback_data": f"open:{c['key']}"}])

    nav = []
    if page > 0:
        nav.append({"text": "◀  Previous", "callback_data": f"list:{page - 1}"})
    if page < pages - 1:
        nav.append({"text": "Next  ▶", "callback_data": f"list:{page + 1}"})
    if nav:
        rows.append(nav)
    rows.append([{"text": "➕  New", "callback_data": "new"},
                 {"text": "⬅  Menu", "callback_data": "menu"}])

    text = ("\U0001F4CB <b>Client files</b>\n"
            f"{rule()}\n"
            f"{len(clients)} total · page {page + 1} of {pages}\n"
            "<i>Newest activity first. Tap a name to open the file.</i>")

    if message_id:
        edit(chat_id, message_id, text, rows)
    else:
        send(chat_id, text, rows)


def show_client(chat_id, key):
    db = load_db()
    c = db.get(key)
    if not c:
        send(chat_id, "⚠️ No file with that key.", BACK)
        return

    typing(chat_id)

    lines = [
        f"\U0001F5C2 <b>{esc(c.get('nameEn') or '(no name)')}</b>",
    ]
    if c.get("nameKu"):
        lines.append(f"<i>{esc(c['nameKu'])}</i>")

    lines += [
        f"🔑 <code>{c['key']}</code>",
        f"📌 {status_label(c.get('status'))}",
        rule(),
        f"📞 {esc(c.get('phone'))}",
        f"🌍 {esc(c.get('nationality'))}   ·   🎂 {esc(c.get('age'))}",
        f"🎓 {esc(c.get('education'))}",
        "",
        "🛠 <b>Experience</b>",
        esc(c.get("experience")),
        "",
        f"⚖️ Arrested before: <b>{esc(c.get('arrested'))}</b>",
    ]
    if c.get("arrestDetails"):
        lines.append(f"     {esc(c['arrestDetails'])}")

    lines.append(f"✈️ {esc(c.get('route'))}")
    if c.get("note"):
        lines += ["", f"💬 <b>Shown to the client</b>\n{esc(c['note'])}"]

    lines += [rule(),
              f"<i>Created {c.get('created')} · updated {c.get('updated')}</i>",
              "",
              "<b>Change status:</b>"]

    # The current status is marked and is not offered as a button again.
    rows = chunk([{"text": ("✔ " if code == c.get("status") else "") + status_label(code),
                   "callback_data": f"set:{c['key']}:{code}"} for code in STATUSES], 2)
    rows.append([{"text": "\U0001F4CB  Client list", "callback_data": "list:0"},
                 {"text": "⬅  Menu", "callback_data": "menu"}])

    send(chat_id, "\n".join(lines), rows)

    for field, caption in (("idPhoto", "🪪 ID / passport"), ("clientPhoto", "📷 Client photo")):
        if c.get(field):
            typing(chat_id, "upload_photo")
            api("sendPhoto", {"chat_id": chat_id, "photo": c[field],
                              "caption": f"{caption} — {c['key']}"})


# --------------------------------------------------------------------------- handlers

def normalize_key(text):
    bare = re.sub(r"[^A-Z0-9]", "", text.upper())
    bare = re.sub(r"^ARY", "", bare)
    return f"ARY-{bare[:4]}-{bare[4:]}" if len(bare) == 8 else None


def handle_message(msg):
    chat_id = msg["chat"]["id"]
    user_id = msg["from"]["id"]
    text = (msg.get("text") or "").strip()

    if user_id not in ADMIN_IDS:
        send(chat_id, "🔒 <b>Staff only</b>\n" + rule() +
                      "\nThis bot manages Aryos Group client files.\n\n"
                      f"Your Telegram ID is <code>{user_id}</code> — send it to an "
                      "administrator if you should have access.")
        return

    if text in ("/start", "/menu"):
        _states.pop(user_id, None)
        typing(chat_id)
        main_menu(chat_id)
        return
    if text in ("/help", "/commands"):
        send(chat_id,
             "❓ <b>Commands</b>\n" + rule() +
             "\n<b>Clients</b>"
             "\n/new — start a client file"
             "\n/list — browse client files"
             "\n/find ARY-XXXX-XXXX — open one file"
             "\n"
             "\n<b>Vacancies</b>"
             "\n/job — add a vacancy"
             "\n/jobs — browse and edit vacancies"
             "\n/drafts — vacancies not yet published"
             "\n/resync — re-download any missing job photos"
             "\n"
             "\n<b>Applications</b>"
             "\n/applications — everyone who applied on the website"
             "\n"
             "\n<b>Anywhere</b>"
             "\n/start — open the menu"
             "\n/cancel — stop what you are filling in"
             "\n\n<i>While answering questions you can tap ⬅ Back to change the "
             "previous answer.</i>", BACK)
        return
    if text in ("/job", "/newjob"):
        _states[user_id] = {"i": 0, "data": {}, "flow": "job"}
        send(chat_id, "\U0001F4BC <b>New vacancy</b>\n"
                      f"{rule()}\n"
                      f"{len(JOB_STEPS)} questions. Tap <b>⬅ Back</b> to fix an "
                      "answer, or <b>✖ Cancel</b> to stop.")
        ask(chat_id, _states[user_id])
        return
    if text == "/jobs":
        list_jobs_screen(chat_id)
        return
    if text == "/drafts":
        list_jobs_screen(chat_id, only="draft")
        return
    if text in ("/applications", "/apps"):
        list_apps_screen(chat_id)
        return
    if text == "/resync":
        send(chat_id, "🔄 Checking job photos…")
        fixed, failed = resync_photos()
        send(chat_id,
             f"🖼 <b>Photo re-sync</b>\n{rule()}\n"
             f"Restored: <b>{fixed}</b>\nFailed: <b>{failed}</b>\n\n"
             "<i>Run this after a redeploy if job photos stopped showing.</i>", BACK)
        return
    if text == "/cancel":
        had = _states.pop(user_id, None)
        send(chat_id, "🗑 File discarded — nothing was saved." if had else "Nothing to cancel.", BACK)
        return
    if text == "/new":
        _states[user_id] = {"i": 0, "data": {}}
        send(chat_id, "➕ <b>New client file</b>\n"
                      f"{rule()}\n"
                      f"{len(STEPS)} short questions. Tap <b>⬅ Back</b> to fix an "
                      "answer, or <b>✖ Cancel</b> to stop.")
        ask(chat_id, _states[user_id])
        return
    if text == "/list":
        list_clients(chat_id)
        return
    if text.startswith("/find"):
        key = normalize_key(text[5:])
        if key:
            show_client(chat_id, key)
        else:
            send(chat_id, "Usage: <code>/find ARY-XXXX-XXXX</code>")
        return

    state = _states.get(user_id)
    if not state:
        # A bare key pasted into the chat opens that file — a common shortcut.
        key = normalize_key(text)
        if key and key in load_db():
            show_client(chat_id, key)
            return
        main_menu(chat_id)
        return

    step = flow_steps(state)[state["i"]]

    if step["kind"] == "photo":
        photos = msg.get("photo") or []
        file_id = photos[-1]["file_id"] if photos else (msg.get("document") or {}).get("file_id")
        if not file_id:
            send(chat_id, "📷 That step needs an image. Send a photo, or attach the "
                          "scan as a file.")
            return
        state["data"][step["id"]] = file_id
        advance(chat_id, user_id, state)
        return

    if not text:
        send(chat_id, "✍️ Please answer this step with text.")
        return

    if step["kind"] == "number":
        if not text.isdigit() or not (step["min"] <= int(text) <= step["max"]):
            send(chat_id, f"🔢 Enter a number between <b>{step['min']}</b> and "
                          f"<b>{step['max']}</b>.")
            return

    state["data"][step["id"]] = text
    advance(chat_id, user_id, state)


def handle_callback(cb):
    source = cb.get("message") or {}
    chat = source.get("chat") or {}
    chat_id = chat.get("id") or cb["from"]["id"]
    message_id = source.get("message_id")     # None for very old messages
    user_id = cb["from"]["id"]

    def done(note=None, alert=False):
        """Clears the button's spinner, optionally with a toast in Telegram."""
        payload = {"callback_query_id": cb["id"]}
        if note:
            payload["text"] = note
            payload["show_alert"] = alert
        api("answerCallbackQuery", payload, timeout=10)

    if user_id not in ADMIN_IDS:
        done("Staff only.", True)
        return

    parts = (cb.get("data") or "").split(":")
    action, rest = parts[0], parts[1:]

    if action == "menu":
        _states.pop(user_id, None)
        done()
        main_menu(chat_id, message_id=message_id)
    elif action == "new":
        done("Starting a new file")
        _states[user_id] = {"i": 0, "data": {}}
        send(chat_id, "➕ <b>New client file</b>\n"
                      f"{rule()}\n"
                      f"{len(STEPS)} short questions. Tap <b>⬅ Back</b> to fix an "
                      "answer, or <b>✖ Cancel</b> to stop.")
        ask(chat_id, _states[user_id])
    elif action == "list":
        done()
        list_clients(chat_id, int(rest[0]) if rest else 0, message_id=message_id)
    elif action == "open":
        done()
        show_client(chat_id, ":".join(rest))
    elif action == "save":
        done("Saving…")
        save_client(chat_id, user_id)
    elif action == "cancel":
        had = _states.pop(user_id, None)
        done("Discarded" if had else None)
        send(chat_id, "🗑 File discarded — nothing was saved." if had else "Cancelled.", BACK)
    elif action == "back":
        state = _states.get(user_id)
        if not state:
            done("Nothing to go back to")
            return
        done("⬅ Previous question")
        go_back(chat_id, user_id, state)
    elif action == "set":
        key, code = rest[0], rest[1]
        if code not in STATUSES:
            done()
            return
        with _lock:
            db = load_db()
            if key not in db:
                done("That file no longer exists", True)
                return
            if db[key].get("status") == code:
                done("Already " + STATUSES[code][0])
                return
            was = db[key].get("status")
            db[key]["status"] = code
            db[key]["updated"] = today()
            save_db(db)
        done(f"Now {STATUSES[code][0]}")
        send(chat_id,
             f"✅ <b>Status updated</b>\n{rule()}\n"
             f"<code>{key}</code>\n"
             f"{status_label(was, 'not set')}  ➜  {status_label(code)}\n\n"
             "<i>The client sees this immediately on the website.</i>")
        show_client(chat_id, key)
    # ---------------------------------------------------------------- vacancies
    elif action == "jnew":
        done("Starting a new vacancy")
        _states[user_id] = {"i": 0, "data": {}, "flow": "job"}
        send(chat_id, "\U0001F4BC <b>New vacancy</b>\n"
                      f"{rule()}\n"
                      f"{len(JOB_STEPS)} questions. Tap <b>⬅ Back</b> to fix an "
                      "answer, or <b>✖ Cancel</b> to stop.")
        ask(chat_id, _states[user_id])
    elif action == "jlist":
        done()
        list_jobs_screen(chat_id, int(rest[0]) if rest and rest[0].isdigit() else 0,
                         message_id=message_id)
    elif action == "jopen":
        done()
        show_job(chat_id, ":".join(rest), message_id=message_id)
    elif action == "jsave":
        publish = bool(rest and rest[0] == "1")
        done("Publishing…" if publish else "Saving draft…")
        save_job(chat_id, user_id, publish=publish)
    elif action == "jedit":
        done()
        edit_menu(chat_id, ":".join(rest), message_id=message_id)
    elif action == "jset":
        job_id, field = rest[0], rest[1]
        step = next((s for s in JOB_STEPS if s["id"] == field), None)
        j = find_job(load_jobs(), job_id)
        if not step or not j:
            done("Cannot edit that", True)
            return
        done("Editing " + field)
        # A one-step interview: answer it and the value is written straight back.
        _states[user_id] = {"i": 0, "data": {}, "one": step,
                            "jobId": job_id, "editing": j.get("title", field)}
        current = j.get(field)
        if field == "tags":
            current = ", ".join(split_tags(current))
        send(chat_id, f"Current value:\n<b>{esc(current or '—')}</b>")
        ask(chat_id, _states[user_id])
    elif action == "jphoto":
        job_id = ":".join(rest)
        j = find_job(load_jobs(), job_id)
        if not j:
            done("That vacancy no longer exists", True)
            return
        done("Send the new photo")
        step = next(s for s in JOB_STEPS if s["id"] == "photo")
        _states[user_id] = {"i": 0, "data": {}, "one": step,
                            "jobId": job_id, "editing": j.get("title", "")}
        ask(chat_id, _states[user_id])
    elif action == "jpub":
        job_id = ":".join(rest)
        with _lock:
            jobs = load_jobs()
            j = find_job(jobs, job_id)
            if not j:
                done("That vacancy no longer exists", True)
                return
            j["published"] = not j.get("published")
            j["updated"] = today()
            save_jobs(jobs)
            now_live = j["published"]
        done("Now live" if now_live else "Hidden from the website")
        show_job(chat_id, job_id, message_id=message_id)
    elif action == "jdup":
        job_id = ":".join(rest)
        with _lock:
            jobs = load_jobs()
            src = find_job(jobs, job_id)
            if not src:
                done("That vacancy no longer exists", True)
                return
            copy = dict(src)
            copy["id"] = new_job_id(jobs)
            copy["title"] = (src.get("title", "") + " (copy)")[:80]
            copy["published"] = False          # never publish a copy by accident
            copy["created"] = copy["updated"] = today()
            copy["photo"] = ""                 # re-attach an image deliberately
            copy["photoFileId"] = src.get("photoFileId", "")
            jobs.insert(0, copy)
            save_jobs(jobs)
        done("Copied as a draft")
        if copy.get("photoFileId"):
            path = download_photo(copy["photoFileId"], copy["id"])
            if path:
                with _lock:
                    jobs = load_jobs()
                    t = find_job(jobs, copy["id"])
                    if t:
                        t["photo"] = path
                        save_jobs(jobs)
        show_job(chat_id, copy["id"])
    elif action == "jdel":
        job_id = ":".join(rest)
        j = find_job(load_jobs(), job_id)
        if not j:
            done("Already gone")
            return
        done()
        send(chat_id,
             f"🗑 <b>Delete this vacancy?</b>\n{rule()}\n"
             f"<b>{esc(j.get('title'))}</b> — {esc(j.get('city'))}, {esc(j.get('country'))}\n"
             f"<code>{job_id}</code>\n\n<i>This cannot be undone.</i>",
             [[{"text": "🗑  Yes, delete it", "callback_data": f"jdelyes:{job_id}"}],
              [{"text": "⬅  Keep it", "callback_data": f"jopen:{job_id}"}]])
    elif action == "jdelyes":
        job_id = ":".join(rest)
        with _lock:
            jobs = load_jobs()
            j = find_job(jobs, job_id)
            title = j.get("title", job_id) if j else job_id
            rel = (j or {}).get("photo")
            jobs = [x for x in jobs if x.get("id") != job_id]
            save_jobs(jobs)
        if rel:
            try:
                os.remove(os.path.join(MEDIA_ROOT, rel))
            except OSError:
                pass
        done("Deleted")
        send(chat_id, f"🗑 <b>{esc(title)}</b> deleted.")
        list_jobs_screen(chat_id)
    # ---------------------------------------------------------------- applications
    elif action == "alist":
        done()
        list_apps_screen(chat_id, int(rest[0]) if rest and rest[0].isdigit() else 0,
                         message_id=message_id)
    elif action == "aopen":
        done()
        show_app(chat_id, ":".join(rest))
    elif action == "aconv":
        done("Creating the client file…")
        convert_app(chat_id, user_id, ":".join(rest))
    elif action == "adel":
        app_id = ":".join(rest)
        a = find_app(load_apps(), app_id)
        if not a:
            done("Already gone")
            return
        done()
        send(chat_id,
             f"🗑 <b>Delete this application?</b>\n{rule()}\n"
             f"<b>{esc(a.get('answers', {}).get('fullName', app_id))}</b>\n"
             f"<code>{app_id}</code>\n\n"
             "<i>The photos are deleted too. This cannot be undone.</i>",
             [[{"text": "🗑  Yes, delete it", "callback_data": f"adelyes:{app_id}"}],
              [{"text": "⬅  Keep it", "callback_data": f"aopen:{app_id}"}]])
    elif action == "adelyes":
        app_id = ":".join(rest)
        with _lock:
            apps = load_apps()
            a = find_app(apps, app_id)
            photos = list((a or {}).get("photos", {}).values())
            apps = [x for x in apps if x.get("id") != app_id]
            save_apps(apps)
        for rel in photos:
            try:
                os.remove(os.path.join(MEDIA_ROOT, rel))
            except OSError:
                pass
        done("Deleted")
        send(chat_id, f"🗑 Application <code>{app_id}</code> deleted.")
        list_apps_screen(chat_id)
    elif action == "pick":
        state = _states.get(user_id)
        if not state:
            done("That file was already closed")
            return
        step = flow_steps(state)[state["i"]]
        value = ":".join(rest)
        if value == "__other":
            done()
            send(chat_id, "✏️ Type your answer instead:")
            return
        if value == "__skip":
            done("Skipped")
            state["data"][step["id"]] = ""
        else:
            done(value[:60])
            state["data"][step["id"]] = value
        advance(chat_id, user_id, state)
    else:
        done()


# --------------------------------------------------------------------------- public API

def jobs_payload():
    """Published vacancies in the shape the website's job cards expect.

    Drafts are withheld, and `posted` is derived here rather than stored so a
    card never claims a job was added "3 days ago" months later.
    """
    out = []
    for j in load_jobs():
        if not j.get("published"):
            continue
        country = j.get("country", "")
        out.append({
            "id": j.get("id"),
            "title": j.get("title", ""),
            "country": country,
            "city": j.get("city", ""),
            "region": j.get("region") or COUNTRY_REGION.get(country, "Other"),
            "category": j.get("category", ""),
            "salary": j.get("salary", ""),
            "salaryUsd": j.get("salaryUsd", 0),
            "hours": j.get("hours", ""),
            "type": j.get("type", "Full-time"),
            "tags": j.get("tags", []),
            "desc": j.get("desc", ""),
            "photo": ("media/" + j["photo"]) if j.get("photo") else "",
            "posted": posted_label(j.get("created", "")),
        })
    return out


class StatusHandler(BaseHTTPRequestHandler):
    def _send(self, code, body):
        raw = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/apply":
            self._send(404, {"error": "not_found"})
            return

        ip = (self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
              or self.client_address[0])
        if rate_limited(ip):
            self._send(429, {"ok": False, "error": "rate_limited"})
            return

        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        # Three photos at ~1400px plus the answers; 30 MB is generous but finite.
        if length <= 0 or length > 30 * 1024 * 1024:
            self._send(413, {"ok": False, "error": "too_large"})
            return

        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._send(400, {"ok": False, "error": "bad_json"})
            return

        try:
            record = store_application(payload, ip)
        except ValueError as err:
            self._send(400, {"ok": False, "error": str(err)})
            return
        except Exception as err:
            print(f"  ! application failed: {err}")
            self._send(500, {"ok": False, "error": "server"})
            return

        # Answer the browser straight away; pushing to Telegram can take a
        # while with three photos and must not hold the candidate waiting.
        self._send(200, {"ok": True, "id": record["id"]})
        threading.Thread(target=notify_admins, args=(record,), daemon=True).start()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/jobs":
            self._send(200, jobs_payload())
            return

        if parsed.path != "/status":
            self._send(404, {"error": "not_found"})
            return

        key = urllib.parse.parse_qs(parsed.query).get("key", [""])[0].upper().strip()
        if not re.fullmatch(r"ARY-[A-Z0-9]{4}-[A-Z0-9]{4}", key):
            self._send(404, {"error": "not_found"})
            return

        c = load_db().get(key)
        if not c:
            self._send(404, {"error": "not_found"})
            return

        label, step = STATUSES.get(c.get("status"), STATUSES["review"])
        # Deliberately partial: no ID photo, no client photo, no phone, no arrest record.
        self._send(200, {
            "key": key,
            "name": c.get("nameEn") or c.get("nameKu") or "",
            "nationality": c.get("nationality", ""),
            "route": c.get("route", ""),
            "code": c.get("status"),
            "status": label,
            "step": step,
            "submitted": c.get("created"),
            "updated": c.get("updated"),
            "note": c.get("note") or "Your case officer will contact you with the next step.",
        })

    def log_message(self, *args):
        pass                                        # keep the console readable


def serve_status():
    HTTPServer(("127.0.0.1", STATUS_PORT), StatusHandler).serve_forever()


# --------------------------------------------------------------------------- main

def main():
    if not TOKEN:
        print("\n" + "=" * 62)
        print("  TELEGRAM BOT NOT STARTED — no token")
        print("=" * 62)
        print("  Set the TELEGRAM_BOT_TOKEN environment variable to the token")
        print("  @BotFather gave you, then restart.")
        print("  The website is still running; only the bot is disabled.")
        print("=" * 62 + "\n")
        return

    if not ADMIN_IDS:
        print("  ! ADMIN_IDS is empty — nobody will be able to use the bot.")

    print("Connecting to Telegram ...")
    me = api("getMe", {}, timeout=20)

    # These stop the bot but never the website: main() runs in a worker thread
    # under app.py, so returning here leaves the public site serving normally.
    if me is None:
        print("\nCould not reach Telegram from this machine.\n"
              "The token is probably fine — the connection is blocked or too slow.\n"
              "  Locally: turn on a VPN, or use your phone's hotspot.\n"
              "  Hosted:  check the platform allows outbound HTTPS.\n"
              "The website keeps running. Restart once the network is fixed.\n")
        return

    if not me.get("ok"):
        print(f"\nTelegram rejected the token: {me.get('description', 'unknown reason')}\n"
              "Check TELEGRAM_BOT_TOKEN, or get a fresh token from @BotFather.\n"
              "The website keeps running.\n")
        return

    name = me["result"].get("username")

    # A bot cannot use long polling (getUpdates, below) while a webhook is set:
    # Telegram sends updates to the webhook instead and rejects getUpdates with
    # a 409 Conflict, so the bot connects but never sees a message and looks
    # dead. If this bot was ever pointed at a webhook (e.g. an older hosted
    # version), clear it here so polling works.
    hook = api("deleteWebhook", {}, timeout=20)
    if hook is not None and not hook.get("ok"):
        print(f"  ! could not clear an old webhook: {hook.get('description', 'unknown reason')}")

    if os.environ.get("DISABLE_STATUS_SERVER") != "1":
        threading.Thread(target=serve_status, daemon=True).start()

    print(f"Connected as @{name}")
    print(f"Admins: {', '.join(str(i) for i in ADMIN_IDS)}")
    print(f"Status API: http://localhost:{STATUS_PORT}/status?key=ARY-XXXX-XXXX")
    print("Open Telegram and send /start to the bot. Press Ctrl+C here to stop.\n")

    # Long polling holds one connection open for ~25s, which is efficient but
    # many networks silently kill connections that sit idle. If that happens we
    # drop to short polling: many quick requests instead of one slow one.
    poll_seconds = 25
    failures = 0
    offset = None

    while True:
        res = api("getUpdates", {"offset": offset, "timeout": poll_seconds},
                  timeout=poll_seconds + 15)

        if res is None:                              # never reached Telegram
            failures += 1

            if failures == 3 and poll_seconds > 0:
                poll_seconds = 0
                print("  -> your network is dropping long connections;"
                      " switching to short polling")
            elif failures == 12:
                print("\n  Still cannot reach Telegram after several tries.")
                print("  This network is probably filtering api.telegram.org.")
                print("  Turn on a VPN or use your phone's hotspot, then restart.\n")

            time.sleep(2 if poll_seconds == 0 else 3)
            continue

        if not res.get("ok"):
            desc = res.get("description", "unknown error")
            print(f"  ! Telegram said: {desc}")
            # 409 Conflict = a webhook, or a second copy of this bot, is also
            # pulling updates. Clear any webhook and carry on. If it persists,
            # another bot.py is running - close the extra window.
            if "409" in desc or "webhook" in desc.lower() or "conflict" in desc.lower():
                api("deleteWebhook", {}, timeout=20)
            time.sleep(3)
            continue

        if failures:                                 # recovered
            print("  -> connected again")
            failures = 0

        for update in res["result"]:
            offset = update["update_id"] + 1
            try:
                if "message" in update:
                    handle_message(update["message"])
                elif "callback_query" in update:
                    handle_callback(update["callback_query"])
            except Exception as err:                # one bad update must not stop the bot
                print(f"  ! update {update['update_id']} failed: {err}")

        if poll_seconds == 0:
            time.sleep(1.5)                          # short polling: don't hammer


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped.")
