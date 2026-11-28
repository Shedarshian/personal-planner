"""Private loopback companion for the GitHub Pages frontend."""

import argparse
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
from datetime import date, datetime, time, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


ROOT = Path(__file__).resolve().parent
MAX_BODY = 12 * 1024 * 1024
ASSETS = re.compile(r"/assets/(?:icons/[a-z0-9-]+\.svg|ical\.mjs)")
PUBLIC_FILES = {
    "/": "index.html", "/index.html": "index.html", "/app.js": "app.js",
    "/model.js": "model.js", "/app.css": "app.css", "/ui-layout.json": "ui-layout.json",
    "/tailscale-setup.md": "tailscale-setup.md", "/reminders-setup.md": "reminders-setup.md",
}
INITIAL_TAGS = {
    "study": "学习", "work": "工作", "life": "生活", "exercise": "运动",
    "routine": "日常", "rest": "游玩",
}
DATA_FIELDS = {"events", "plans", "notes", "templates", "feeds", "tags"}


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


def event_window(item, zone):
    day = date.fromisoformat(item["date"])
    if item.get("allDay"):
        start_time = end_time = time.min
    else:
        start_time = time.fromisoformat(item["start"])
        end_time = time.fromisoformat(item["end"])
    end_value = item.get("endDate")
    end_day = date.fromisoformat(end_value) if end_value else day + timedelta(days=end_time <= start_time)
    return datetime.combine(day, start_time, tzinfo=zone), datetime.combine(end_day, end_time, tzinfo=zone)


def valid_state(value):
    return isinstance(value, dict) and set(value) == DATA_FIELDS and all(
        isinstance(value[key], list) and all(isinstance(row, dict) and isinstance(row.get("id"), str)
                                            for row in value[key]) for key in DATA_FIELDS)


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
        if item.get("allDay"):
            lines += ["DTSTART;VALUE=DATE:" + start.strftime("%Y%m%d"), "DTEND;VALUE=DATE:" + end.strftime("%Y%m%d")]
        else:
            lines += ["DTSTART:" + stamp(start), "DTEND:" + stamp(end)]
        lines += ["END:VEVENT"]
    return "\r\n".join(lines + ["END:VCALENDAR", ""])


def reminders_for(state, zone, now):
    items = []
    for item in state["events"]:
        reminder = item.get("reminder")
        if not isinstance(reminder, dict) or not reminder.get("enabled") or item.get("completedAt"):
            continue
        try:
            start, _ = event_window(item, zone)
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
                "CREATE TABLE IF NOT EXISTS subscriptions (key TEXT PRIMARY KEY, tags TEXT NOT NULL, include_external INTEGER NOT NULL, zone TEXT NOT NULL);")
            db.execute("INSERT OR IGNORE INTO planner VALUES (1,0,?)", (json.dumps(empty_state(), ensure_ascii=False),))

    def open_db(self):
        return sqlite3.connect(self.file, timeout=5)

    def state(self):
        with self.open_db() as db:
            revision, raw = db.execute("SELECT revision, data FROM planner WHERE id=1").fetchone()
        return revision, json.loads(raw)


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
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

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
        path = urlsplit(self.path).path
        if path.startswith("/api/") and not self.origin_allowed():
            return self.json(403, {"error": "来源未授权"})
        if path == "/api/health":
            return self.json(200, {"service": "personal-planner", "ok": True})
        if path == "/api/state":
            if self.auth(self.server.secret):
                revision, data = self.server.state()
                return self.json(200, {"revision": revision, "data": data})
            return
        if path == "/api/reminders":
            if self.auth(self.server.reminder_secret):
                _, state = self.server.state()
                now = datetime.now(self.server.zone)
                return self.json(200, {"from": now.isoformat(timespec="seconds"),
                                       "until": (now + timedelta(days=7)).isoformat(timespec="seconds"),
                                       "reminders": reminders_for(state, self.server.zone, now)})
            return
        match = re.fullmatch(r"/calendar/([A-Za-z0-9_-]{30,})\.ics", path)
        if match:
            with self.server.open_db() as db:
                scope = db.execute("SELECT tags, include_external, zone FROM subscriptions WHERE key=?", match.groups()).fetchone()
            if not scope:
                return self.json(404, {"error": "订阅不存在"})
            _, state = self.server.state()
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
            if path == "/api/state":
                new_state = payload.get("data")
                if not valid_state(new_state) or type(payload.get("revision")) is not int:
                    raise ValueError("数据格式无效")
                with self.server.open_db() as db:
                    updated = db.execute("UPDATE planner SET revision=revision+1, data=? WHERE id=1 AND revision=?",
                                         (json.dumps(new_state, ensure_ascii=False), payload["revision"]))
                    if updated.rowcount != 1:
                        return self.json(409, {"error": "数据版本已变化"})
                return self.json(200, {"revision": payload["revision"] + 1})
            if path == "/api/subscriptions":
                tags = payload.get("tags")
                if not isinstance(tags, list) or not all(isinstance(tag, str) for tag in tags):
                    raise ValueError("标签格式无效")
                zone = payload.get("zone") or str(self.server.zone)
                parse_zone(zone)
                key = secrets.token_urlsafe(32)
                with self.server.open_db() as db:
                    db.execute("INSERT INTO subscriptions VALUES (?,?,?,?)",
                               (key, json.dumps(tags), int(bool(payload.get("external"))), zone))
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
