"""
Aryos Group — single-process web + Telegram bot server.

Run locally:
  TELEGRAM_BOT_TOKEN=... ADMIN_IDS=123456789 python app.py
Windows PowerShell:
  $env:TELEGRAM_BOT_TOKEN="..."; $env:ADMIN_IDS="123456789"; py -3 app.py

Hosted deployments:
  Set TELEGRAM_BOT_TOKEN and ADMIN_IDS as environment variables.
  The app listens on PORT (default 8787) and serves both the website and
  /status. No Cloudflare tunnel, webhook, or separate frontend server is used.
"""
import os
import posixpath
import threading

# Load the local .env file without requiring third-party packages.
ROOT_FOR_ENV = os.path.dirname(os.path.abspath(__file__))
ENV_FOR_APP = os.path.join(ROOT_FOR_ENV, ".env")
if os.path.exists(ENV_FOR_APP):
    with open(ENV_FOR_APP, "r", encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key, value = key.strip(), value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in ("\"", "'"):
                value = value[1:-1]
            os.environ.setdefault(key, value)

os.environ["DISABLE_STATUS_SERVER"] = "1"
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import bot.bot as telegram_bot

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", "10000"))

class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def _send(self, code, body):
        import json
        raw = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    # API routes are matched on the exact path, never a prefix: "/jobs" is the
    # vacancies endpoint, but "/jobs.html" is a page and must fall through to
    # the static file server.
    API_PATHS = ("/status", "/jobs", "/apply", "/health")

    def _api_path(self):
        from urllib.parse import urlparse
        path = urlparse(self.path).path
        return path if path in self.API_PATHS else None

    # ---------------------------------------------------------------- security
    #
    # The static handler would otherwise serve the entire project directory —
    # including .env, the bot source, and (without a volume) clients.json and
    # applications.json. Nothing is public unless it is named here.

    PUBLIC_FILES = {
        "/", "/index.html", "/jobs.html", "/visa.html", "/employers.html",
        "/contact.html", "/terms.html",
        "/style.css", "/script.js",
        "/favicon.ico", "/robots.txt", "/sitemap.xml",
    }
    MEDIA_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg",
                   ".ico", ".mp4", ".webm", ".txt"}

    def _is_public(self):
        from urllib.parse import urlparse, unquote
        path = unquote(urlparse(self.path).path)

        # Normalise first, so /media/../app.py cannot masquerade as media.
        path = posixpath.normpath(path)
        if not path.startswith("/") or ".." in path.split("/"):
            return False

        if path in self.PUBLIC_FILES:
            return True

        if path.startswith("/media/"):
            return os.path.splitext(path)[1].lower() in self.MEDIA_TYPES

        return False

    def translate_path(self, path):
        """Serve uploaded images from the volume, everything else from the repo.

        Job and applicant photographs are written to DATA_DIR when a volume is
        mounted, so a request for /media/jobs/ARY-1042.jpg has to be answered
        from there. Images that ship with the code (the founder portrait, the
        KYC examples, the hero poster) still live in the repo, so we fall back
        to it whenever the volume has no such file.
        """
        if telegram_bot.USING_VOLUME:
            from urllib.parse import urlparse, unquote
            clean = unquote(urlparse(path).path)
            if clean.startswith("/media/"):
                rel = clean[len("/media/"):].lstrip("/")
                # Refuse anything trying to climb out of the media directory.
                candidate = os.path.normpath(
                    os.path.join(telegram_bot.MEDIA_ROOT, rel))
                if candidate.startswith(os.path.normpath(telegram_bot.MEDIA_ROOT)):
                    if os.path.exists(candidate):
                        return candidate
        return super().translate_path(path)

    def do_GET(self):
        route = self._api_path()
        if route == "/health":
            self._send(200, {"ok": True})
            return
        if route in ("/status", "/jobs"):
            # Reuse the bot's endpoints: /status for a single client file,
            # /jobs for the vacancies the admin manages from Telegram.
            telegram_bot.StatusHandler.do_GET(self)
            return

        if not self._is_public():
            self.send_error(404, "Not Found")
            return

        super().do_GET()

    def do_HEAD(self):
        if self._api_path() or self._is_public():
            super().do_HEAD()
            return
        self.send_error(404, "Not Found")

    def do_POST(self):
        # Applications submitted from the website's Apply wizard.
        if self._api_path() == "/apply":
            telegram_bot.StatusHandler.do_POST(self)
            return
        self._send(404, {"error": "not_found"})

    def do_OPTIONS(self):
        if self._api_path():
            telegram_bot.StatusHandler.do_OPTIONS(self)
            return
        self.send_response(204)
        self.end_headers()

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args))

def run_bot():
    """The bot runs beside the website. A crash here must never take the
    website with it, so everything is caught and reported."""
    try:
        telegram_bot.main()
    except Exception as err:                       # noqa: BLE001 - last resort
        print(f"  ! Telegram bot stopped: {err!r}")
        print("  ! The website is unaffected. Fix the cause and redeploy.")

def banner():
    admins = ", ".join(str(i) for i in sorted(telegram_bot.ADMIN_IDS)) or "NONE SET"
    store = telegram_bot.DATA_DIR if telegram_bot.USING_VOLUME else "(ephemeral — inside the app)"
    jobs = len(telegram_bot.load_jobs())

    print("=" * 60)
    print("  ARYOS GROUP")
    print("=" * 60)
    print(f"  Website     : listening on port {PORT}")
    print(f"  Data store  : {store}")
    print(f"  Vacancies   : {jobs} on file")
    print(f"  Admin IDs   : {admins}")
    print(f"  Bot token   : {'set' if telegram_bot.TOKEN else 'MISSING — bot disabled'}")
    if not telegram_bot.USING_VOLUME:
        print()
        print("  ! No DATA_DIR set. Client files, applications and uploaded")
        print("  ! photos will be LOST on the next redeploy. Mount a volume")
        print("  ! and set DATA_DIR to its path before going live.")
    print("=" * 60)


if __name__ == "__main__":
    banner()

    threading.Thread(target=run_bot, name="telegram-bot", daemon=True).start()

    server = ThreadingHTTPServer(("0.0.0.0", PORT), AppHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()
