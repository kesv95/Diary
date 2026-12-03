"""Plan(할 일) · Do(실행 기록) · See(회고)의 입력 검증과 DB 처리."""
from datetime import date, datetime, timedelta, timezone

PRIORITY_TO_DB = {"high": 1, "medium": 2, "low": 3}
PRIORITY_FROM_DB = {value: key for key, value in PRIORITY_TO_DB.items()}
STATUSES = ("in_progress", "done")
DUE_FILTERS = ("overdue", "today", "week", "none")

# 화면에 보이는 정렬 이름과 실제 ORDER BY를 한곳에서 정의해 둘이 어긋나지 않게 한다.
_DUE_ASC = "CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date ASC"
SORTS = {
    "due_asc": (
        "마감일 빠른 순",
        "마감일 없음은 맨 뒤 → 우선순위 높은 순 → 먼저 만든 순",
        f"{_DUE_ASC}, t.priority ASC, t.id ASC",
    ),
    "due_desc": (
        "마감일 늦은 순",
        "마감일 없음은 맨 뒤 → 우선순위 높은 순 → 먼저 만든 순",
        "CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date DESC, "
        "t.priority ASC, t.id ASC",
    ),
    "priority_desc": (
        "우선순위 높은 순",
        "마감일 빠른 순(없음은 뒤) → 먼저 만든 순",
        f"t.priority ASC, {_DUE_ASC}, t.id ASC",
    ),
    "priority_asc": (
        "우선순위 낮은 순",
        "마감일 빠른 순(없음은 뒤) → 먼저 만든 순",
        f"t.priority DESC, {_DUE_ASC}, t.id ASC",
    ),
    "estimate_asc": (
        "예상 시간 짧은 순",
        "예상 시간 없음은 맨 뒤 → 먼저 만든 순",
        "CASE WHEN t.estimate_minutes IS NULL THEN 1 ELSE 0 END, "
        "t.estimate_minutes ASC, t.id ASC",
    ),
    "estimate_desc": (
        "예상 시간 긴 순",
        "예상 시간 없음은 맨 뒤 → 먼저 만든 순",
        "CASE WHEN t.estimate_minutes IS NULL THEN 1 ELSE 0 END, "
        "t.estimate_minutes DESC, t.id ASC",
    ),
    "created_desc": ("최근 만든 순", "", "t.id DESC"),
    "created_asc": ("먼저 만든 순", "", "t.id ASC"),
}
DEFAULT_SORT = "due_asc"


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------- 입력 검증 ----------

def _text(value, label, max_length, required=False):
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(400, f"{label}: 문자열이어야 합니다.")
    value = value.strip()
    if "\x00" in value:
        raise ApiError(400, f"{label}: 사용할 수 없는 문자가 있습니다.")
    if required and not value:
        raise ApiError(400, f"{label}: 필수 입력입니다.")
    if len(value) > max_length:
        raise ApiError(400, f"{label}: {max_length}자 이내로 입력하세요.")
    return value


def _date(value, label, required=False):
    if value in (None, ""):
        if required:
            raise ApiError(400, f"{label}: 필수 입력입니다.")
        return None
    try:
        parsed = date.fromisoformat(value)
    except (TypeError, ValueError):
        raise ApiError(400, f"{label}: YYYY-MM-DD 형식의 날짜여야 합니다.")
    if parsed.isoformat() != value:
        raise ApiError(400, f"{label}: YYYY-MM-DD 형식의 날짜여야 합니다.")
    return value


def _minutes(value, label, required=False):
    if value in (None, ""):
        if required:
            raise ApiError(400, f"{label}: 필수 입력입니다.")
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 100000:
        raise ApiError(400, f"{label}: 1~100000 사이의 정수(분)여야 합니다.")
    return value


def _choice(value, label, choices):
    if not isinstance(value, str) or value not in choices:
        raise ApiError(400, f"{label}: {', '.join(choices)} 중 하나여야 합니다.")
    return value


def _tags(value):
    if value is None:
        return []
    if not isinstance(value, list):
        raise ApiError(400, "태그: 목록이어야 합니다.")
    tags = []
    for item in value:
        if not isinstance(item, str):
            raise ApiError(400, "태그: 문자열 목록이어야 합니다.")
        tag = _text(item.strip().lstrip("#"), "태그", 30)
        if tag and tag not in tags:
            tags.append(tag)
    if len(tags) > 10:
        raise ApiError(400, "태그: 최대 10개까지 입력할 수 있습니다.")
    return tags


def _require_object(body):
    if not isinstance(body, dict):
        raise ApiError(400, "요청 본문은 JSON 객체여야 합니다.")
    return body


def _collect(body, validators, creating):
    """생성이면 모든 필드를, 수정이면 요청에 담긴 필드만 검증한다."""
    _require_object(body)
    unknown = set(body) - set(validators)
    if unknown:
        raise ApiError(400, f"알 수 없는 항목: {', '.join(sorted(unknown))}")
    values = {
        name: check(body.get(name))
        for name, check in validators.items()
        if creating or name in body
    }
    if not values:
        raise ApiError(400, "수정할 항목이 없습니다.")
    return values


def _insert(conn, table, values):
    # table/컬럼 이름은 코드에 고정된 값만 들어오고, 사용자 입력은 모두 파라미터로 전달한다.
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    row = conn.all(
        f"INSERT INTO {table} ({columns}) VALUES ({marks}) RETURNING id",
        values.values(),
    )[0]
    return row["id"]


def _update(conn, table, row_id, values):
    assignments = ", ".join(f"{column} = ?" for column in values)
    conn.execute(
        f"UPDATE {table} SET {assignments} WHERE id = ?",
        [*values.values(), row_id],
    )


def _delete(conn, table, row_id, label):
    if conn.execute(f"DELETE FROM {table} WHERE id = ?", [row_id]).rowcount == 0:
        raise ApiError(404, f"{label}을(를) 찾을 수 없습니다.")


# ---------- Plan: 할 일 ----------

TASK_FIELDS = {
    "title": lambda v: _text(v, "할 일 내용", 200, required=True),
    "notes": lambda v: _text(v, "메모", 2000),
    "due_date": lambda v: _date(v, "마감일"),
    "start_date": lambda v: _date(v, "시작일"),
    "priority": lambda v: PRIORITY_TO_DB[
        _choice("medium" if v is None else v, "우선순위", tuple(PRIORITY_TO_DB))
    ],
    "tags": _tags,
    "estimate_minutes": lambda v: _minutes(v, "예상 시간"),
    "status": lambda v: _choice("in_progress" if v is None else v, "상태", STATUSES),
}

_TASK_SELECT = """
    SELECT t.*,
           COALESCE((SELECT SUM(l.minutes) FROM do_logs l WHERE l.task_id = t.id), 0)
               AS actual_minutes
    FROM tasks t
"""


def _hydrate_tasks(conn, rows):
    if not rows:
        return rows
    marks = ", ".join("?" for _ in rows)
    tags = {}
    for row in conn.all(
        f"SELECT task_id, tag FROM task_tags WHERE task_id IN ({marks}) "
        "ORDER BY task_id, position",
        [row["id"] for row in rows],
    ):
        tags.setdefault(row["task_id"], []).append(row["tag"])
    for row in rows:
        row["priority"] = PRIORITY_FROM_DB[row["priority"]]
        row["tags"] = tags.get(row["id"], [])
        row["actual_minutes"] = int(row["actual_minutes"])
    return rows


def get_task(conn, task_id):
    row = conn.one(f"{_TASK_SELECT} WHERE t.id = ?", [task_id])
    if not row:
        raise ApiError(404, "할 일을 찾을 수 없습니다.")
    return _hydrate_tasks(conn, [row])[0]


def _set_tags(conn, task_id, tags):
    conn.execute("DELETE FROM task_tags WHERE task_id = ?", [task_id])
    for position, tag in enumerate(tags):
        conn.execute(
            "INSERT INTO task_tags (task_id, tag, position) VALUES (?, ?, ?)",
            [task_id, tag, position],
        )


def _check_period(values, current=None):
    """시작일~마감일을 맞춘다. 하루짜리 일정은 시작일을 저장하지 않는다."""
    current = current or {}
    # 마감일을 지우면서 시작일을 말하지 않았으면 기간도 함께 없앤다.
    if "due_date" in values and values["due_date"] is None and "start_date" not in values:
        values["start_date"] = None
    start = values.get("start_date", current.get("start_date"))
    due = values.get("due_date", current.get("due_date"))
    if start is None:
        return
    if due is None:
        raise ApiError(400, "시작일을 넣으려면 마감일도 입력하세요.")
    if start > due:
        raise ApiError(400, "시작일은 마감일보다 늦을 수 없습니다.")
    if start == due:
        values["start_date"] = None


def create_task(conn, body):
    values = _collect(body, TASK_FIELDS, creating=True)
    _check_period(values)
    tags = values.pop("tags")
    stamp = now()
    values.update(created_at=stamp, updated_at=stamp)
    values["completed_at"] = stamp if values["status"] == "done" else None
    task_id = _insert(conn, "tasks", values)
    _set_tags(conn, task_id, tags)
    return get_task(conn, task_id)


def update_task(conn, task_id, body):
    current = get_task(conn, task_id)
    values = _collect(body, TASK_FIELDS, creating=False)
    _check_period(values, current)
    tags = values.pop("tags", None)
    stamp = now()
    if "status" in values and values["status"] != current["status"]:
        values["completed_at"] = stamp if values["status"] == "done" else None
    values["updated_at"] = stamp
    _update(conn, "tasks", task_id, values)
    if tags is not None:
        _set_tags(conn, task_id, tags)
    return get_task(conn, task_id)


def delete_task(conn, task_id):
    # 태그와 실행 기록은 외래키 ON DELETE CASCADE로 함께 삭제된다.
    _delete(conn, "tasks", task_id, "할 일")


def list_tasks(conn, query):
    where, params = [], []

    keyword = _text(query.get("q"), "검색어", 100)
    if keyword:
        escaped = keyword.replace("!", "!!").replace("%", "!%").replace("_", "!_")
        pattern = f"%{escaped}%"
        where.append(
            "(LOWER(t.title) LIKE LOWER(?) ESCAPE '!' "
            "OR LOWER(t.notes) LIKE LOWER(?) ESCAPE '!' "
            "OR EXISTS (SELECT 1 FROM task_tags s WHERE s.task_id = t.id "
            "AND LOWER(s.tag) LIKE LOWER(?) ESCAPE '!'))"
        )
        params += [pattern] * 3

    if query.get("status"):
        where.append("t.status = ?")
        params.append(_choice(query["status"], "상태", STATUSES))

    if query.get("priority"):
        where.append("t.priority = ?")
        params.append(
            PRIORITY_TO_DB[_choice(query["priority"], "우선순위", tuple(PRIORITY_TO_DB))]
        )

    if query.get("tag"):
        where.append(
            "EXISTS (SELECT 1 FROM task_tags f WHERE f.task_id = t.id AND f.tag = ?)"
        )
        params.append(_text(query["tag"], "태그", 30))

    if query.get("due"):
        due = _choice(query["due"], "마감일 조건", DUE_FILTERS)
        if due == "none":
            where.append("t.due_date IS NULL")
        else:
            # '오늘'은 서버 시간대가 아니라 사용자의 브라우저 날짜를 기준으로 한다.
            today = _date(query.get("today"), "오늘 날짜", required=True)
            if due == "today":
                where.append("t.due_date = ?")
                params.append(today)
            elif due == "overdue":
                where.append("t.due_date < ? AND t.status <> 'done'")
                params.append(today)
            else:  # week: 오늘부터 7일
                end = (date.fromisoformat(today) + timedelta(days=6)).isoformat()
                where.append("t.due_date BETWEEN ? AND ?")
                params += [today, end]

    sort = _choice(query.get("sort") or DEFAULT_SORT, "정렬", tuple(SORTS))
    label, detail, order_by = SORTS[sort]

    sql = _TASK_SELECT
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += f" ORDER BY {order_by}"

    return {
        "tasks": _hydrate_tasks(conn, conn.all(sql, params)),
        "total": conn.one("SELECT COUNT(*) AS n FROM tasks")["n"],
        "tags": [
            row["tag"]
            for row in conn.all("SELECT DISTINCT tag FROM task_tags ORDER BY tag")
        ],
        "sort": {"key": sort, "label": label, "detail": detail},
        "sort_options": [{"key": key, "label": value[0]} for key, value in SORTS.items()],
    }


# ---------- Do: 실행 기록 ----------

LOG_FIELDS = {
    "task_id": lambda v: _positive_id(v),
    "log_date": lambda v: _date(v, "실행 날짜", required=True),
    "minutes": lambda v: _minutes(v, "실제 시간", required=True),
    "content": lambda v: _text(v, "실행 내용", 2000, required=True),
}

_LOG_SELECT = """
    SELECT l.*, t.title AS task_title, t.estimate_minutes AS task_estimate_minutes
    FROM do_logs l JOIN tasks t ON t.id = l.task_id
"""


def _positive_id(value):
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 2147483647:
        raise ApiError(400, "할 일: 연결할 할 일을 선택하세요.")
    return value


def get_log(conn, log_id):
    row = conn.one(f"{_LOG_SELECT} WHERE l.id = ?", [log_id])
    if not row:
        raise ApiError(404, "실행 기록을 찾을 수 없습니다.")
    return row


def list_logs(conn, query):
    day = _date(query.get("date"), "날짜")
    sql, params = _LOG_SELECT, []
    if day:
        sql += " WHERE l.log_date = ?"
        params.append(day)
    sql += " ORDER BY l.log_date DESC, l.id DESC"
    return {"logs": conn.all(sql, params)}


def create_log(conn, body):
    values = _collect(body, LOG_FIELDS, creating=True)
    get_task(conn, values["task_id"])
    stamp = now()
    values.update(created_at=stamp, updated_at=stamp)
    return get_log(conn, _insert(conn, "do_logs", values))


def update_log(conn, log_id, body):
    get_log(conn, log_id)
    values = _collect(body, LOG_FIELDS, creating=False)
    if "task_id" in values:
        get_task(conn, values["task_id"])
    values["updated_at"] = now()
    _update(conn, "do_logs", log_id, values)
    return get_log(conn, log_id)


def delete_log(conn, log_id):
    _delete(conn, "do_logs", log_id, "실행 기록")


# ---------- See: 회고 ----------

REVIEW_FIELDS = {
    "review_date": lambda v: _date(v, "회고 날짜", required=True),
    "good": lambda v: _text(v, "잘한 점", 2000),
    "problem": lambda v: _text(v, "아쉬운 점", 2000),
    "next_action": lambda v: _text(v, "다음 행동", 2000),
}


def get_review(conn, review_id):
    row = conn.one("SELECT * FROM reviews WHERE id = ?", [review_id])
    if not row:
        raise ApiError(404, "회고를 찾을 수 없습니다.")
    return row


def list_reviews(conn, query):
    return {"reviews": conn.all("SELECT * FROM reviews ORDER BY review_date DESC")}


def _check_review(conn, review, own_id=None):
    if not any(review[name] for name in ("good", "problem", "next_action")):
        raise ApiError(400, "회고 내용을 한 항목 이상 입력하세요.")
    other = conn.one(
        "SELECT id FROM reviews WHERE review_date = ?", [review["review_date"]]
    )
    if other and other["id"] != own_id:
        raise ApiError(409, "그 날짜의 회고가 이미 있습니다. 기존 회고를 수정하세요.")


def create_review(conn, body):
    values = _collect(body, REVIEW_FIELDS, creating=True)
    _check_review(conn, values)
    stamp = now()
    values.update(created_at=stamp, updated_at=stamp)
    return get_review(conn, _insert(conn, "reviews", values))


def update_review(conn, review_id, body):
    current = get_review(conn, review_id)
    values = _collect(body, REVIEW_FIELDS, creating=False)
    _check_review(conn, {**current, **values}, own_id=review_id)
    values["updated_at"] = now()
    _update(conn, "reviews", review_id, values)
    return get_review(conn, review_id)


def delete_review(conn, review_id):
    _delete(conn, "reviews", review_id, "회고")


# ---------- Plan-Do-See 연계 요약 ----------

def day_summary(conn, query):
    """선택한 날짜의 계획(마감일)·실행(기록)·회고를 한 번에 모은다."""
    day = _date(query.get("date"), "날짜", required=True)
    planned = _hydrate_tasks(
        conn,
        conn.all(
            f"{_TASK_SELECT} WHERE t.due_date = ? ORDER BY t.priority, t.id", [day]
        ),
    )
    logs = list_logs(conn, {"date": day})["logs"]
    return {
        "date": day,
        "planned": planned,
        "logs": logs,
        "review": conn.one("SELECT * FROM reviews WHERE review_date = ?", [day]),
        "totals": {
            "planned_count": len(planned),
            "done_count": sum(task["status"] == "done" for task in planned),
            "estimate_minutes": sum(task["estimate_minutes"] or 0 for task in planned),
            "actual_minutes": sum(log["minutes"] for log in logs),
        },
    }
