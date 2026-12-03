"""Plan-Do-See 다이어리 서버. 실행: python server.py"""
import gzip
import hmac
import json
import os
import re
import socket
import sys
import traceback
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlsplit

import db
import diary

STATIC_DIR = db.BASE_DIR / "static"
CORS_ORIGINS = {
    origin.strip().rstrip("/")
    for origin in os.environ.get("CORS_ORIGINS", "").split(",")
    if origin.strip()
}
API_TOKEN = os.environ.get("DIARY_API_TOKEN", "")
# 이 목록에 있는 파일만 제공한다. (DB 파일이나 소스 코드가 노출되지 않도록)
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/config.js": ("config.js", "text/javascript; charset=utf-8"),
    "/pageturn.js": ("pageturn.js", "text/javascript; charset=utf-8"),
    "/vendor/jquery-3.7.1.min.js": ("vendor/jquery-3.7.1.min.js", "text/javascript; charset=utf-8"),
    "/vendor/turn.js": ("vendor/turn.js", "text/javascript; charset=utf-8"),
    "/vendor/license.txt": ("vendor/license.txt", "text/plain; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/paper.svg": ("paper.svg", "image/svg+xml"),
    "/leather.svg": ("leather.svg", "image/svg+xml"),
    "/fonts/GowunBatang-Regular.ttf": ("fonts/GowunBatang-Regular.ttf", "font/ttf"),
    "/fonts/GowunBatang-Bold.ttf": ("fonts/GowunBatang-Bold.ttf", "font/ttf"),
    "/fonts/GowunBatang-OFL.txt": ("fonts/GowunBatang-OFL.txt", "text/plain; charset=utf-8"),
}
MAX_BODY_BYTES = 64 * 1024

# 자원 이름 → (목록, 생성, 수정, 삭제)
RESOURCES = {
    "tasks": (diary.list_tasks, diary.create_task, diary.update_task, diary.delete_task),
    "logs": (diary.list_logs, diary.create_log, diary.update_log, diary.delete_log),
    "reviews": (
        diary.list_reviews,
        diary.create_review,
        diary.update_review,
        diary.delete_review,
    ),
}
API_PATH = re.compile(r"^/api/(tasks|logs|reviews)(?:/([0-9]{1,9}))?$")


# 글꼴은 파일이 커서 압축해 보낸다. 압축에 시간이 걸리므로 결과를 보관해 한 번만 압축한다.
@lru_cache(maxsize=None)
def compressed(name):
    return gzip.compress((STATIC_DIR / name).read_bytes(), 6, mtime=0)


class Handler(BaseHTTPRequestHandler):
    server_version = "PlanDoSee"

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_PATCH(self):
        self._handle("PATCH")

    def do_DELETE(self):
        self._handle("DELETE")

    def do_OPTIONS(self):
        self._handle("OPTIONS")

    def _handle(self, method):
        url = urlsplit(self.path)
        origin = self.headers.get("Origin", "").rstrip("/")
        try:
            if method == "OPTIONS":
                if origin not in CORS_ORIGINS:
                    self._send_json(403, {"error": "허용되지 않은 웹사이트입니다."})
                    return
                self._send(204, b"", "text/plain; charset=utf-8", origin=origin)
                return
            if url.path.startswith("/api/") and API_TOKEN:
                supplied = self.headers.get("Authorization", "")
                if not hmac.compare_digest(supplied, f"Bearer {API_TOKEN}"):
                    self._send_json(401, {"error": "API 접근 토큰이 필요합니다."})
                    return
            if origin and origin not in CORS_ORIGINS:
                self._send_json(403, {"error": "허용되지 않은 웹사이트입니다."})
                return
            if method == "GET" and url.path in STATIC_FILES:
                name, content_type = STATIC_FILES[url.path]
                # 글꼴은 크고 바뀌지 않으므로 브라우저에 보관해 새로고침 때 글자가 깜빡이지 않게 한다.
                cache = "max-age=604800" if content_type.startswith("font/") else "no-store"
                zipped = content_type.startswith("font/") and "gzip" in self.headers.get(
                    "Accept-Encoding", "")
                data = compressed(name) if zipped else (STATIC_DIR / name).read_bytes()
                self._send(200, data, content_type, cache, "gzip" if zipped else None)
                return
            status, payload = self._route(method, url.path, dict(parse_qsl(url.query)))
            self._send_json(status, payload)
        except diary.ApiError as error:
            self._send_json(error.status, {"error": error.message})
        except Exception:
            traceback.print_exc()
            self._send_json(500, {"error": "서버 오류가 발생했습니다."})

    def _route(self, method, path, query):
        if path == "/api/day" and method == "GET":
            with db.connect() as conn:
                return 200, diary.day_summary(conn, query)

        match = API_PATH.match(path)
        if not match:
            raise diary.ApiError(404, "없는 주소입니다.")
        list_, create, update, delete = RESOURCES[match.group(1)]
        row_id = int(match.group(2)) if match.group(2) else None
        body = self._read_json() if method in ("POST", "PATCH") else None

        # with 블록을 벗어나 commit이 끝난 뒤에 응답한다.
        with db.connect() as conn:
            if row_id is None and method == "GET":
                return 200, list_(conn, query)
            if row_id is None and method == "POST":
                return 201, create(conn, body)
            if row_id is not None and method == "PATCH":
                return 200, update(conn, row_id, body)
            if row_id is not None and method == "DELETE":
                delete(conn, row_id)
                return 200, {"deleted": row_id}
            raise diary.ApiError(405, "지원하지 않는 요청입니다.")

    def _read_json(self):
        # JSON 요청만 받아 다른 사이트의 HTML 폼으로는 데이터를 바꿀 수 없게 한다.
        content_type = self.headers.get("Content-Type", "").split(";")[0].strip()
        if content_type != "application/json":
            raise diary.ApiError(415, "Content-Type은 application/json이어야 합니다.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise diary.ApiError(400, "잘못된 요청 길이입니다.")
        if not 0 < length <= MAX_BODY_BYTES:
            raise diary.ApiError(400, "요청 본문이 없거나 너무 큽니다.")
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise diary.ApiError(400, "올바른 JSON이 아닙니다.")

    def _send_json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, data, "application/json; charset=utf-8")

    def _send(self, status, data, content_type, cache="no-store", encoding=None, origin=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        if encoding:
            self.send_header("Content-Encoding", encoding)
            self.send_header("Vary", "Accept-Encoding")
        origin = origin or self.headers.get("Origin", "").rstrip("/")
        if origin and origin in CORS_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        # 화면 글꼴(대구중구 읍성체)을 위해 글꼴에 한해서만 외부 주소 하나를 허용한다.
        self.send_header(
            "Content-Security-Policy", "default-src 'self'; font-src 'self' https://cdn.jsdelivr.net"
        )
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    # Windows에서는 기본 설정(주소 재사용)이면 같은 포트에 서버가 두 개 떠도 오류가 나지 않고,
    # 요청이 이전 서버로 갈 수 있다. 그래서 Windows에서는 포트를 혼자만 쓰도록 잠근다.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    db.init_db()
    if CORS_ORIGINS and not API_TOKEN:
        sys.exit("CORS_ORIGINS를 설정할 때는 DIARY_API_TOKEN도 설정해야 합니다.")
    # 기본값은 이 PC에서만 접속 가능. 외부에 열려면 HOST=0.0.0.0 을 지정한다.
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8000"))
    try:
        server = Server((host, port), Handler)
    except OSError as error:
        sys.exit(
            f"{port} 포트로 서버를 시작할 수 없습니다. 이미 실행 중인 서버가 있으면 먼저 종료하거나, "
            f"PORT 환경변수로 다른 포트를 지정하세요. ({error})"
        )
    print(f"DB: {db.describe()}")
    print(f"http://{host}:{port}  (종료: Ctrl+C)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
