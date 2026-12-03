"""DB 연결과 스키마.

DATABASE_URL 환경변수가 있으면 PostgreSQL, 없으면 로컬 SQLite 파일을 사용한다.
SQL은 '?' 자리표시자로 작성하고 PostgreSQL에서는 '%s'로 바꿔 실행한다.
"""
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_SQLITE_PATH = BASE_DIR / "data" / "diary.db"

SCHEMA = [
    # Plan: 할 일
    """
    CREATE TABLE IF NOT EXISTS tasks (
        id               {pk},
        title            TEXT NOT NULL,
        notes            TEXT NOT NULL DEFAULT '',
        status           TEXT NOT NULL DEFAULT 'in_progress'
                         CHECK (status IN ('in_progress', 'done')),
        due_date         TEXT,
        start_date       TEXT,
        priority         INTEGER NOT NULL DEFAULT 2 CHECK (priority IN (1, 2, 3)),
        estimate_minutes INTEGER CHECK (estimate_minutes > 0),
        completed_at     TEXT,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS task_tags (
        task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        tag      TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (task_id, tag)
    )
    """,
    # Do: 실행 기록 (할 일에 연결)
    """
    CREATE TABLE IF NOT EXISTS do_logs (
        id         {pk},
        task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        log_date   TEXT NOT NULL,
        minutes    INTEGER NOT NULL CHECK (minutes > 0),
        content    TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    # See: 하루 회고 (날짜로 계획·실행과 연결)
    """
    CREATE TABLE IF NOT EXISTS reviews (
        id          {pk},
        review_date TEXT NOT NULL UNIQUE,
        good        TEXT NOT NULL DEFAULT '',
        problem     TEXT NOT NULL DEFAULT '',
        next_action TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_do_logs_task ON do_logs(task_id)",
    "CREATE INDEX IF NOT EXISTS idx_do_logs_date ON do_logs(log_date)",
]


def database_url():
    return os.environ.get("DATABASE_URL", "").strip()


def sqlite_path():
    return Path(os.environ.get("DIARY_DB_PATH") or DEFAULT_SQLITE_PATH)


def describe():
    """실행 로그용 설명. 접속 문자열(비밀번호 포함)은 출력하지 않는다."""
    return "PostgreSQL (DATABASE_URL)" if database_url() else f"SQLite ({sqlite_path()})"


class Database:
    def __init__(self, raw, is_postgres):
        self._raw = raw
        self._is_postgres = is_postgres

    def execute(self, sql, params=()):
        if self._is_postgres:
            sql = sql.replace("?", "%s")
        return self._raw.execute(sql, tuple(params))

    def all(self, sql, params=()):
        return [dict(row) for row in self.execute(sql, params).fetchall()]

    def one(self, sql, params=()):
        rows = self.all(sql, params)
        return rows[0] if rows else None


@contextmanager
def connect():
    """요청 하나당 트랜잭션 하나. 정상 종료면 commit, 예외면 rollback."""
    url = database_url()
    if url:
        import psycopg
        from psycopg.rows import dict_row

        raw = psycopg.connect(url, row_factory=dict_row)
    else:
        path = sqlite_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        raw = sqlite3.connect(path, timeout=10)
        raw.row_factory = sqlite3.Row
        raw.execute("PRAGMA foreign_keys = ON")
    try:
        yield Database(raw, bool(url))
        raw.commit()
    except BaseException:
        raw.rollback()
        raise
    finally:
        raw.close()


def init_db():
    pk = (
        "INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY"
        if database_url()
        else "INTEGER PRIMARY KEY AUTOINCREMENT"
    )
    with connect() as conn:
        for statement in SCHEMA:
            conn.execute(statement.format(pk=pk))
        _add_missing_columns(conn)


# 먼저 만들어진 DB에는 나중에 생긴 열이 없다. 기존 기록은 그대로 두고 열만 더한다.
def _add_missing_columns(conn):
    if database_url():
        conn.execute("ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_date TEXT")
    elif "start_date" not in {row["name"] for row in conn.all("PRAGMA table_info(tasks)")}:
        conn.execute("ALTER TABLE tasks ADD COLUMN start_date TEXT")
