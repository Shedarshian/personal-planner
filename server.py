"""Private loopback companion for the GitHub Pages frontend."""

import argparse
import hmac
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import socket
import ssl
import sqlite3
from contextlib import closing, contextmanager
from datetime import date, datetime, time, timedelta, timezone
from http.client import HTTPException, HTTPSConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from urllib.parse import parse_qs, quote, urljoin, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


ROOT = Path(__file__).resolve().parent
MAX_BODY = 12 * 1024 * 1024
MAX_CALENDAR = 2 * 1024 * 1024
CALENDAR_TIMEOUT = 7
CALENDAR_REDIRECTS = {301, 302, 303, 307, 308}
CALENDAR_TLS = ssl.create_default_context()
ASSETS = re.compile(r"/assets/(?:icons/[a-z0-9-]+\.svg|ical\.mjs)")
PUBLIC_FILES = {
    "/": "index.html", "/index.html": "index.html", "/app.js": "app.js",
    "/model.js": "model.js", "/finance.js": "finance.js", "/app.css": "app.css", "/ui-layout.json": "ui-layout.json",
    "/tailscale-setup.md": "tailscale-setup.md", "/reminders-setup.md": "reminders-setup.md",
}
INITIAL_TAGS = {
    "study": "学习", "work": "工作", "life": "生活", "exercise": "运动",
    "routine": "日常", "rest": "游玩",
}
DATA_FIELDS = {"events", "plans", "notes", "templates", "feeds", "tags"}
FINANCE_FIELDS = {"financeCategories", "financeEntries", "financeBudgets"}


def calendar_url(value):
    if not isinstance(value, str) or len(value) > 4096 or re.search(r"[\x00-\x20\x7f\\]", value):
        raise ValueError("请输入完整的 HTTPS 或 webcal 订阅网址")
    url = urlsplit(re.sub(r"^webcal:", "https:", value, flags=re.IGNORECASE))
    if url.scheme != "https" or not url.hostname or url.username is not None or url.password is not None or url.port == 0:
        raise ValueError("请提供公开的 HTTPS 或 webcal 订阅网址")
    return url


def public_calendar_addresses(host, port):
    addresses = []
    for family, _, _, _, sockaddr in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
        address = ipaddress.ip_address(sockaddr[0])
        if isinstance(address, ipaddress.IPv6Address):
            if address.sixtofour is not None or address.teredo is not None:
                continue
            address = address.ipv4_mapped or address
        if address.is_global and not address.is_multicast and not address.is_reserved:
            candidate = (family, sockaddr)
            if candidate not in addresses:
                addresses.append(candidate)
    if not addresses:
        raise ValueError("订阅网址需要指向可公开访问的网络地址")
    return addresses


class CalendarConnection(HTTPSConnection):
    def __init__(self, host, port, family, address, timeout):
        super().__init__(host, port, timeout=timeout, context=CALENDAR_TLS)
        self.family = family
        self.address = address

    def connect(self):
        # Connect to the validated address and verify TLS against the URL hostname.
        sock = socket.socket(self.family, socket.SOCK_STREAM)
        try:
            sock.settimeout(self.timeout)
            sock.connect(self.address)
            self.sock = CALENDAR_TLS.wrap_socket(sock, server_hostname=self.host)
        except OSError:
            sock.close()
            raise


def download_calendar(url, deadline):
    host = url.hostname.encode("idna").decode("ascii")
    port = url.port or 443
    target = quote(url.path or "/", safe="/!$&'()*+,;=:@%")
    if url.query:
        target += "?" + quote(url.query, safe="/?!$&'()*+,;=:@%")
    failure = None
    for family, address in public_calendar_addresses(host, port):
        timeout = deadline - monotonic()
        if timeout <= 0:
            raise TimeoutError("日历连接超时")
        connection = CalendarConnection(host, port, family, address, timeout)
        try:
            connection.request("GET", target, headers={"Accept": "text/calendar, */*;q=0.5", "User-Agent": "Personal Planner"})
            with connection.getresponse() as response:
                if response.status in CALENDAR_REDIRECTS and response.getheader("Location"):
                    return response.getheader("Location"), None
                if response.status != 200:
                    raise ValueError(f"日历来源返回 HTTP {response.status}")
                return None, response.read(MAX_CALENDAR + 1)
        except (OSError, HTTPException) as error:
            failure = error
        finally:
            connection.close()
    raise OSError("家中服务暂时无法连接日历来源") from failure


def read_calendar(url):
    deadline = monotonic() + CALENDAR_TIMEOUT
    for _ in range(4):
        redirect, content = download_calendar(url, deadline)
        if redirect is None:
            break
        url = calendar_url(urljoin(url.geturl(), redirect))
    else:
        raise ValueError("日历订阅的跳转次数过多")
    if len(content) > MAX_CALENDAR:
        raise ValueError("日历订阅超过 2 MB")
    text = content.decode("utf-8-sig").lstrip()
    if not (text.startswith("BEGIN:VCALENDAR\n") or text.startswith("BEGIN:VCALENDAR\r\n")):
        raise ValueError("来源没有返回可读取的 .ics 日历")
    return text


def empty_state():
    return {
        **{field: [] for field in DATA_FIELDS},
        "tags": [{"id": key, "name": name, "tone": key, "month": key != "routine"}
                 for key, name in INITIAL_TAGS.items()],
    }


def parse_zone(name):
    try:
        return ZoneInfo(name) if name else timezone.utc
    except (ValueError, ZoneInfoNotFoundError, TypeError) as error:
        raise ValueError("未知时区。Windows 可安装 tzdata 后重试。") from error


def is_point(item):
    explicit = item.get("point")
    if explicit is not None:
        return bool(explicit)
    return (not item.get("allDay") and not item.get("flexible") and bool(item.get("start"))
            and item.get("start") == item.get("end") and item.get("date") == item.get("endDate"))


def event_window(item, zone):
    day = date.fromisoformat(item["date"])
    if item.get("flexible"):
        return datetime.combine(day, time.min, tzinfo=zone), datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    if is_point(item):
        start = datetime.combine(day, time.fromisoformat(item["start"]), tzinfo=zone)
        return start, start
    if item.get("allDay"):
        start_time = end_time = time.min
    else:
        start_time = time.fromisoformat(item["start"])
        end_time = time.fromisoformat(item["end"])
    end_value = item.get("endDate")
    end_day = date.fromisoformat(end_value) if end_value else day + timedelta(days=end_time <= start_time)
    return datetime.combine(day, start_time, tzinfo=zone), datetime.combine(end_day, end_time, tzinfo=zone)


def valid_state(value):
    return isinstance(value, dict) and set(value) in (DATA_FIELDS, DATA_FIELDS | FINANCE_FIELDS) and all(
        isinstance(rows, list) and all(isinstance(row, dict) and isinstance(row.get("id"), str)
                                       for row in rows) for rows in value.values())


def select_events(state, tags, external):
    for item in state["events"]:
        if item.get("source") and not external:
            continue
        labels = {item.get("tag"), *(item.get("tags") or [])} - {"", None}
        if tags and not labels.intersection(tags) and not ("untagged" in tags and not labels):
            continue
        yield item


def ics_text(items, zone):
    def escape(value):
        return str(value).replace("\\", "\\\\").replace("\r\n", "\\n").replace("\n", "\\n").replace("\r", "\\n").replace(",", "\\,").replace(";", "\\;")

    def stamp(value):
        return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Personal Planner//ZH", "CALSCALE:GREGORIAN"]
    now = stamp(datetime.now(timezone.utc))
    for item in items:
        try:
            start, end = event_window(item, zone)
        except (ValueError, TypeError, KeyError):
            continue
        lines += ["BEGIN:VEVENT", f"UID:{escape(item['id'])}@personal-planner", f"DTSTAMP:{now}",
                  "SUMMARY:" + escape(item.get("title", ""))]
        if item.get("allDay") or item.get("flexible"):
            lines += ["DTSTART;VALUE=DATE:" + start.strftime("%Y%m%d"), "DTEND;VALUE=DATE:" + end.strftime("%Y%m%d")]
            if item.get("flexible"):
                value = item.get("durationMinutes")
                if is_point(item):
                    lines.append("X-PERSONAL-PLANNER-FLEXIBLE:POINT")
                elif type(value) is int and 1 <= value <= 1440:
                    lines.append(f"X-PERSONAL-PLANNER-FLEXIBLE:{value}")
        else:
            lines.append("DTSTART:" + stamp(start))
            if not is_point(item):
                lines.append("DTEND:" + stamp(end))
        lines += ["END:VEVENT"]
    return "\r\n".join(lines + ["END:VCALENDAR", ""])


def reminders_for(state, zone, now, day_start=0):
    items = []
    for item in state["events"]:
        reminder = item.get("reminder")
        if not isinstance(reminder, dict) or not reminder.get("enabled") or item.get("completedAt") or item.get("flexible"):
            continue
        try:
            start, _ = event_window(item, zone)
            if item.get("allDay"):
                start = start.replace(hour=day_start)
            minutes = int(reminder.get("minutes", 0))
            if not 0 <= minutes <= 10080:
                continue
        except (ValueError, TypeError, KeyError):
            continue
        alert = start - timedelta(minutes=minutes)
        if now <= alert <= now + timedelta(days=7):
            items.append({"id": item["id"], "title": str(item.get("title", ""))[:200],
                          "alertAt": alert.isoformat(timespec="seconds"), "urgent": bool(reminder.get("urgent"))})
    return sorted(items, key=lambda item: item["alertAt"])


class PlannerServer(ThreadingHTTPServer):
    def __init__(self, args, secret, reminder_secret):
        super().__init__(("127.0.0.1", args.port), Handler)
        self.file = args.database
        self.secret = secret
        self.reminder_secret = reminder_secret
        self.origins = set(args.origin)
        self.zone = parse_zone(args.timezone)
        with self.open_db() as db:
            db.executescript(
                "CREATE TABLE IF NOT EXISTS planner (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);"
                "CREATE TABLE IF NOT EXISTS subscriptions (key TEXT PRIMARY KEY, tags TEXT NOT NULL, include_external INTEGER NOT NULL, zone TEXT NOT NULL, archive TEXT NOT NULL DEFAULT 'main');"
                "CREATE TABLE IF NOT EXISTS archives (id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, import_key TEXT UNIQUE);")
            db.execute("INSERT OR IGNORE INTO planner VALUES (1,0,?)", (json.dumps(empty_state(), ensure_ascii=False),))
            db.execute("INSERT OR IGNORE INTO archives SELECT 'main','家中默认',revision,data,NULL FROM planner WHERE id=1")
            if "archive" not in {row[1] for row in db.execute("PRAGMA table_info(subscriptions)")}:
                db.execute("ALTER TABLE subscriptions ADD COLUMN archive TEXT NOT NULL DEFAULT 'main'")

    @contextmanager
    def open_db(self):
        with closing(sqlite3.connect(self.file, timeout=5)) as db, db:
            yield db

    def state(self, archive="main"):
        with self.open_db() as db:
            row = db.execute("SELECT revision, data FROM archives WHERE id=?", (archive,)).fetchone()
        return (row[0], json.loads(row[1])) if row else None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # The request path of an .ics subscription contains its bearer capability.
        return

    def origin_allowed(self):
        origin = self.headers.get("Origin")
        if not origin:
            return True
        if origin in self.server.origins:
            return True
        parsed = urlsplit(origin)
        return parsed.scheme in {"http", "https"} and parsed.netloc == self.headers.get("Host")

    def send(self, status, body=b"", content_type="application/json; charset=utf-8"):
        self.send_response(status)
        origin = self.headers.get("Origin")
        if origin and self.origin_allowed():
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        try:
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        except ConnectionError:
            self.close_connection = True

    def json(self, status, value):
        return self.send(status, json.dumps(value, ensure_ascii=False).encode("utf-8"))

    def auth(self, secret):
        supplied = self.headers.get("Authorization", "").encode("utf-8")
        if secret and hmac.compare_digest(supplied, ("Bearer " + secret).encode("utf-8")):
            return True
        self.json(401, {"error": "访问密钥无效"})
        return False

    def do_OPTIONS(self):
        if not self.path.startswith("/api/") or not self.origin_allowed():
            return self.json(403, {"error": "来源未授权"})
        self.send_response(204)
        if self.headers.get("Origin"):
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.end_headers()

    def do_HEAD(self):
        return self.do_GET()

    def do_GET(self):
        request = urlsplit(self.path)
        path = request.path
        query = parse_qs(request.query)
        archive = query.get("archive", ["main"])[0]
        if path.startswith("/api/") and not self.origin_allowed():
            return self.json(403, {"error": "来源未授权"})
        if path == "/api/health":
            return self.json(200, {"service": "personal-planner", "ok": True, "archives": True})
        if path == "/api/archives":
            if self.auth(self.server.secret):
                with self.server.open_db() as db:
                    rows = db.execute("SELECT id,name,revision FROM archives ORDER BY id!='main',rowid").fetchall()
                return self.json(200, {"archives": [{"id": key, "name": name, "revision": rev} for key, name, rev in rows]})
            return
        if path == "/api/state":
            if self.auth(self.server.secret):
                state = self.server.state(archive)
                if state is None:
                    return self.json(404, {"error": "找不到存档"})
                revision, data = state
                return self.json(200, {"revision": revision, "data": data, "finance": True})
            return
        if path == "/api/reminders":
            if self.auth(self.server.reminder_secret):
                result = self.server.state(archive)
                if result is None:
                    return self.json(404, {"error": "找不到存档"})
                _, state = result
                try:
                    zone_name = query.get("zone", [None])[0]
                    zone = parse_zone(zone_name) if zone_name else self.server.zone
                    day_start = int(query.get("dayStart", ["0"])[0])
                    if day_start not in {0, 6}:
                        raise ValueError("不支持的计划日起点")
                except ValueError as error:
                    return self.json(400, {"error": str(error)})
                now = datetime.now(zone)
                return self.json(200, {"from": now.isoformat(timespec="seconds"),
                                       "until": (now + timedelta(days=7)).isoformat(timespec="seconds"),
                                       "reminders": reminders_for(state, zone, now, day_start)})
            return
        match = re.fullmatch(r"/calendar/([A-Za-z0-9_-]{30,})\.ics", path)
        if match:
            with self.server.open_db() as db:
                scope = db.execute("SELECT tags, include_external, zone, archive FROM subscriptions WHERE key=?", match.groups()).fetchone()
            if not scope:
                return self.json(404, {"error": "订阅不存在"})
            result = self.server.state(scope[3])
            if result is None:
                return self.json(404, {"error": "找不到存档"})
            _, state = result
            text = ics_text(select_events(state, set(json.loads(scope[0])), bool(scope[1])), parse_zone(scope[2]))
            return self.send(200, text.encode("utf-8"), "text/calendar; charset=utf-8")
        name = PUBLIC_FILES.get(path) or (path[1:] if ASSETS.fullmatch(path) else None)
        if not name:
            return self.json(404, {"error": "找不到页面"})
        file = ROOT / name
        if not file.is_file():
            return self.json(404, {"error": "找不到文件"})
        media = "text/javascript" if file.suffix in {".js", ".mjs"} else mimetypes.guess_type(file)[0] or "text/plain"
        return self.send(200, file.read_bytes(), media + ("; charset=utf-8" if media.startswith("text/") else ""))

    def do_POST(self):
        path = urlsplit(self.path).path
        if not self.origin_allowed():
            return self.json(403, {"error": "来源未授权"})
        if not self.auth(self.server.secret):
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= MAX_BODY:
                return self.json(413, {"error": "请求内容过大或为空"})
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("请求格式无效")
            if path == "/api/calendar/import":
                try:
                    url = calendar_url(payload.get("url"))
                except ValueError:
                    return self.json(400, {"error": "请输入公开的 HTTPS 或 webcal 订阅网址"})
                try:
                    text = read_calendar(url)
                except UnicodeDecodeError:
                    return self.json(502, {"error": "日历的文件编码无法读取"})
                except ValueError as error:
                    return self.json(502, {"error": str(error)})
                except OSError:
                    return self.json(502, {"error": "家中服务暂时无法连接日历来源"})
                return self.json(200, {"ics": text})
            if path == "/api/state":
                new_state = payload.get("data")
                archive = payload.get("archive", "main")
                if not isinstance(archive, str) or not valid_state(new_state) or type(payload.get("revision")) is not int:
                    raise ValueError("数据格式无效")
                with self.server.open_db() as db:
                    # A cached frontend can still save the original planner fields.
                    updated = db.execute("UPDATE archives SET revision=revision+1, data=json_patch(data, ?) WHERE id=? AND revision=?",
                                         (json.dumps(new_state, ensure_ascii=False), archive, payload["revision"]))
                    if updated.rowcount != 1:
                        return self.json(409, {"error": "数据版本已变化"})
                return self.json(200, {"revision": payload["revision"] + 1})
            if path == "/api/archives":
                name, value = payload.get("name"), payload.get("data")
                import_key = payload.get("importKey")
                if not isinstance(name, str) or not 0 < len(name.strip()) <= 80 or not valid_state(value):
                    raise ValueError("存档内容无效")
                if import_key is not None and (not isinstance(import_key, str) or not re.fullmatch(r"[\da-f]{64}", import_key)):
                    raise ValueError("存档来源无效")
                key = secrets.token_hex(12)
                with self.server.open_db() as db:
                    created = db.execute("INSERT INTO archives VALUES (?,?,0,?,?) ON CONFLICT(import_key) DO NOTHING",
                                         (key, name.strip(), json.dumps(value, ensure_ascii=False), import_key)).rowcount == 1
                    if not created:
                        key, name = db.execute("SELECT id,name FROM archives WHERE import_key=?", (import_key,)).fetchone()
                return self.json(201 if created else 200, {"id": key, "name": name.strip(), "created": created})
            if path == "/api/archives/rename":
                archive, name, previous = payload.get("archive"), payload.get("name"), payload.get("previousName")
                if not isinstance(archive, str) or not isinstance(name, str) or not isinstance(previous, str) or not 0 < len(name.strip()) <= 80:
                    raise ValueError("存档名称无效")
                name = name.strip()
                with self.server.open_db() as db:
                    changed = db.execute("UPDATE archives SET name=? WHERE id=? AND name=?", (name, archive, previous)).rowcount
                    if not changed:
                        row = db.execute("SELECT name FROM archives WHERE id=?", (archive,)).fetchone()
                        if row is None:
                            return self.json(404, {"error": "找不到存档"})
                        if row[0] != name:
                            return self.json(409, {"error": "另一设备已重命名此存档。请重新打开重命名窗口。"})
                return self.json(200, {"id": archive, "name": name})
            if path == "/api/subscriptions":
                tags = payload.get("tags")
                if not isinstance(tags, list) or not all(isinstance(tag, str) for tag in tags):
                    raise ValueError("标签格式无效")
                zone = payload.get("zone") or str(self.server.zone)
                parse_zone(zone)
                archive = payload.get("archive", "main")
                if not isinstance(archive, str) or self.server.state(archive) is None:
                    return self.json(404, {"error": "找不到存档"})
                key = secrets.token_urlsafe(32)
                with self.server.open_db() as db:
                    db.execute("INSERT INTO subscriptions (key,tags,include_external,zone,archive) VALUES (?,?,?,?,?)",
                               (key, json.dumps(tags), int(bool(payload.get("external"))), zone, archive))
                return self.json(201, {"id": key, "path": f"/calendar/{key}.ics"})
            if path == "/api/subscriptions/revoke":
                key = payload.get("id")
                if not isinstance(key, str):
                    raise ValueError("订阅 ID 无效")
                with self.server.open_db() as db:
                    db.execute("DELETE FROM subscriptions WHERE key=?", (key,))
                return self.json(200, {"ok": True})
            return self.json(404, {"error": "找不到接口"})
        except (ValueError, TypeError, KeyError):
            return self.json(400, {"error": "请求或时区格式有误，请检查配置"})
        except sqlite3.Error:
            return self.json(500, {"error": "家中数据暂时无法保存"})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--database", type=Path, default=ROOT / "personal-planner.sqlite3")
    parser.add_argument("--timezone", default=os.getenv("PLANNER_TIMEZONE", "Asia/Tokyo"))
    parser.add_argument("--origin", action="append", default=[])
    args = parser.parse_args()
    token = os.getenv("PLANNER_ACCESS_TOKEN", "")
    reminder_token = os.getenv("PLANNER_REMINDERS_TOKEN", "")
    if len(token) < 24:
        parser.error("设置至少 24 个字符的 PLANNER_ACCESS_TOKEN 后再运行。")
    if reminder_token and (len(reminder_token) < 24 or reminder_token == token):
        parser.error("PLANNER_REMINDERS_TOKEN 必须独立设置且不少于 24 个字符。")
    server = PlannerServer(args, token, reminder_token)
    print(f"Personal Planner is running at http://127.0.0.1:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        return
    finally:
        server.server_close()


if __name__ == "__main__":
    mimetypes.add_type("text/plain", ".md")
    main()
