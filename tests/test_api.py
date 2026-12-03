"""T06-C09 ~ C20과 영속성 검증. 실행: python -m unittest discover -s tests -v

실제 서버 프로세스를 임시 SQLite DB로 띄워 HTTP로 확인한다. 본인 데이터(data/diary.db)는 건드리지 않는다.
"""
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class DiaryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.port = free_port()
        self.start_server()

    def tearDown(self):
        self.stop_server()
        self.temp.cleanup()

    def start_server(self):
        env = {**os.environ, "PORT": str(self.port), "HOST": "127.0.0.1",
               "DIARY_DB_PATH": str(Path(self.temp.name) / "test.db")}
        env.pop("DATABASE_URL", None)
        self.process = subprocess.Popen(
            [sys.executable, str(ROOT / "server.py")], env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.time() + 10
        while True:
            try:
                urlopen(f"http://127.0.0.1:{self.port}/", timeout=1).close()
                return
            except (URLError, OSError):
                if time.time() > deadline:
                    raise
                time.sleep(0.05)

    def stop_server(self):
        self.process.terminate()
        self.process.wait(timeout=10)

    def call(self, method, path, body=None, expect=None, content_type="application/json"):
        data = None if body is None else json.dumps(body).encode()
        request = Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method,
                          headers={"Content-Type": content_type} if data else {})
        try:
            with urlopen(request, timeout=5) as response:
                status, raw = response.status, response.read()
        except HTTPError as error:
            status, raw = error.code, error.read()
        expected = expect or (201 if method == "POST" else 200)
        self.assertEqual(status, expected, raw.decode())
        return json.loads(raw)

    def create(self, title, **fields):
        return self.call("POST", "/api/tasks", {"title": title, **fields})

    def tasks(self, **query):
        return self.call("GET", f"/api/tasks?{urlencode(query)}")

    def titles(self, **query):
        return [task["title"] for task in self.tasks(**query)["tasks"]]

    def test_c09_c10_c13_create_update_delete(self):
        task = self.create("처음 내용")
        self.assertEqual(self.titles(), ["처음 내용"])
        self.call("PATCH", f"/api/tasks/{task['id']}", {"title": "바뀐 내용"})
        self.assertEqual(self.titles(), ["바뀐 내용"])
        self.call("DELETE", f"/api/tasks/{task['id']}")
        self.assertEqual(self.titles(), [])
        self.call("DELETE", f"/api/tasks/{task['id']}", expect=404)

    def test_c11_c12_complete_and_reopen(self):
        task = self.create("할 일")
        self.assertEqual(task["status"], "in_progress")
        done = self.call("PATCH", f"/api/tasks/{task['id']}", {"status": "done"})
        self.assertEqual(done["status"], "done")
        self.assertIsNotNone(done["completed_at"])
        reopened = self.call("PATCH", f"/api/tasks/{task['id']}", {"status": "in_progress"})
        self.assertEqual(reopened["status"], "in_progress")
        self.assertIsNone(reopened["completed_at"])

    def test_c14_to_c17_fields_are_saved(self):
        task = self.create("상세", due_date="2026-12-01", priority="high",
                           tags=["#과제", "공부", "과제", " "], estimate_minutes=90)
        saved = self.tasks()["tasks"][0]
        self.assertEqual(saved["due_date"], "2026-12-01")
        self.assertEqual(saved["priority"], "high")
        self.assertEqual(saved["tags"], ["과제", "공부"])
        self.assertEqual(saved["estimate_minutes"], 90)
        # 일부 필드만 수정하면 나머지는 유지된다.
        partial = self.call("PATCH", f"/api/tasks/{task['id']}", {"priority": "low"})
        self.assertEqual((partial["due_date"], partial["tags"], partial["estimate_minutes"]),
                         ("2026-12-01", ["과제", "공부"], 90))
        cleared = self.call("PATCH", f"/api/tasks/{task['id']}",
                            {"due_date": None, "tags": [], "estimate_minutes": None})
        self.assertEqual((cleared["due_date"], cleared["tags"], cleared["estimate_minutes"]),
                         (None, [], None))

    def test_task_period(self):
        task = self.create("여러 날", start_date="2026-11-24", due_date="2026-11-27")
        self.assertEqual((task["start_date"], task["due_date"]), ("2026-11-24", "2026-11-27"))
        # 하루짜리는 시작일을 저장하지 않는다.
        self.assertIsNone(self.create("하루", start_date="2026-11-27",
                                      due_date="2026-11-27")["start_date"])
        for body in ({"title": "a", "start_date": "2026-11-27"},
                     {"title": "a", "start_date": "2026-11-28", "due_date": "2026-11-27"},
                     {"title": "a", "start_date": "2026-02-30", "due_date": "2026-03-01"}):
            with self.subTest(body=body):
                self.call("POST", "/api/tasks", body, expect=400)
        url = f"/api/tasks/{task['id']}"
        # 일부만 고쳐도 저장돼 있는 값과 함께 검사한다.
        self.call("PATCH", url, {"due_date": "2026-11-23"}, expect=400)
        self.call("PATCH", url, {"start_date": "2026-11-28"}, expect=400)
        self.assertEqual(self.call("PATCH", url, {"status": "done"})["start_date"], "2026-11-24")
        cleared = self.call("PATCH", url, {"due_date": None})
        self.assertEqual((cleared["start_date"], cleared["due_date"]), (None, None))

    def test_old_database_gets_start_date_without_losing_records(self):
        self.create("예전 기록", due_date="2026-11-26", tags=["과제"])
        self.stop_server()
        # 시작일 열이 생기기 전의 DB 모양으로 되돌린다.
        raw = sqlite3.connect(Path(self.temp.name) / "test.db")
        raw.execute("ALTER TABLE tasks DROP COLUMN start_date")
        raw.commit()
        raw.close()
        self.start_server()
        saved = self.tasks()["tasks"][0]
        self.assertEqual((saved["title"], saved["due_date"], saved["start_date"], saved["tags"]),
                         ("예전 기록", "2026-11-26", None, ["과제"]))

    def test_invalid_input_is_rejected(self):
        for body in ({}, {"title": "   "}, {"title": "a", "due_date": "2026-02-30"},
                     {"title": "a", "due_date": "20261201"}, {"title": "a", "priority": "urgent"},
                     {"title": "a", "estimate_minutes": 0}, {"title": "a", "estimate_minutes": 1.5},
                     {"title": "a", "estimate_minutes": True}, {"title": "a", "tags": "과제"},
                     {"title": "a", "hack": 1}):
            with self.subTest(body=body):
                self.call("POST", "/api/tasks", body, expect=400)
        self.call("POST", "/api/tasks", {"title": "a"}, expect=415, content_type="text/plain")
        self.assertEqual(self.tasks()["total"], 0)

    def test_c18_search(self):
        self.create("Python 공부")
        self.create("운동", notes="저녁 달리기")
        self.create("장보기", tags=["생활"])
        self.create("100% 달성")
        self.assertEqual(self.titles(q="python"), ["Python 공부"])
        self.assertEqual(self.titles(q="달리기"), ["운동"])
        self.assertEqual(self.titles(q="생활"), ["장보기"])
        # %, _ 는 와일드카드가 아니라 글자로 검색된다.
        self.assertEqual(self.titles(q="%"), ["100% 달성"])
        self.assertEqual(self.titles(q="_"), [])
        self.assertEqual(self.titles(q="' OR 1=1 --"), [])

    def test_c19_filters(self):
        self.create("지남", due_date="2026-11-25", priority="high", tags=["과제"])
        self.create("지났지만 완료", due_date="2026-11-24", status="done")
        self.create("오늘", due_date="2026-11-26", tags=["과제"])
        self.create("6일 뒤", due_date="2026-12-02", priority="low")
        self.create("7일 뒤", due_date="2026-12-03")
        self.create("없음")
        today = "2026-11-26"
        self.assertEqual(self.titles(status="done"), ["지났지만 완료"])
        self.assertEqual(len(self.titles(status="in_progress")), 5)
        self.assertEqual(self.titles(priority="high"), ["지남"])
        self.assertEqual(self.titles(tag="과제"), ["지남", "오늘"])
        self.assertEqual(self.titles(due="overdue", today=today), ["지남"])
        self.assertEqual(self.titles(due="today", today=today), ["오늘"])
        self.assertEqual(self.titles(due="week", today=today), ["오늘", "6일 뒤"])
        self.assertEqual(self.titles(due="none"), ["없음"])
        self.assertEqual(self.titles(tag="과제", priority="high", q="지"), ["지남"])
        self.assertEqual(self.tasks(status="done")["total"], 6)

    def test_c20_sorting(self):
        self.create("A", due_date="2026-12-10", priority="low", estimate_minutes=30)
        self.create("B", priority="high")
        self.create("C", due_date="2026-12-01", priority="medium", estimate_minutes=120)
        self.create("D", due_date="2026-12-10", priority="high", estimate_minutes=10)
        expected = {
            "due_asc": ["C", "D", "A", "B"],
            "due_desc": ["D", "A", "C", "B"],
            "priority_desc": ["D", "B", "C", "A"],
            "priority_asc": ["A", "C", "D", "B"],
            "estimate_asc": ["D", "A", "C", "B"],
            "estimate_desc": ["C", "A", "D", "B"],
            "created_desc": ["D", "C", "B", "A"],
            "created_asc": ["A", "B", "C", "D"],
        }
        for key, order in expected.items():
            with self.subTest(sort=key):
                result = self.tasks(sort=key)
                self.assertEqual([task["title"] for task in result["tasks"]], order)
                labels = {o["key"]: o["label"] for o in result["sort_options"]}
                self.assertEqual(result["sort"]["label"], labels[key])
        self.assertEqual(self.tasks()["sort"]["key"], "due_asc")
        self.call("GET", "/api/tasks?sort=title", expect=400)

    def test_plan_do_see_link_and_persistence_after_restart(self):
        task = self.create("보고서", due_date="2026-11-26", estimate_minutes=60,
                           tags=["과제"], priority="high")
        log = self.call("POST", "/api/logs", {"task_id": task["id"], "log_date": "2026-11-26",
                                              "minutes": 45, "content": "초안"})
        self.call("PATCH", f"/api/logs/{log['id']}", {"minutes": 50})
        review = self.call("POST", "/api/reviews",
                           {"review_date": "2026-11-26", "good": "시작함"})
        self.call("POST", "/api/reviews", {"review_date": "2026-11-26", "good": "중복"}, expect=409)
        self.call("PATCH", f"/api/reviews/{review['id']}", {"next_action": "마무리"})
        self.call("PATCH", f"/api/reviews/{review['id']}",
                  {"good": "", "next_action": ""}, expect=400)
        self.call("PATCH", f"/api/tasks/{task['id']}", {"status": "done"})
        before = self.call("GET", "/api/day?date=2026-11-26")
        self.assertEqual(before["totals"], {"planned_count": 1, "done_count": 1,
                                            "estimate_minutes": 60, "actual_minutes": 50})
        self.assertEqual(before["planned"][0]["actual_minutes"], 50)

        self.stop_server()
        self.start_server()

        self.assertEqual(self.call("GET", "/api/day?date=2026-11-26"), before)
        self.assertEqual(before["review"]["next_action"], "마무리")

        # 할 일을 지우면 연결된 실행 기록도 지워지고, 날짜 회고는 남는다.
        self.call("DELETE", f"/api/tasks/{task['id']}")
        self.assertEqual(self.call("GET", "/api/logs")["logs"], [])
        self.assertEqual(self.tasks()["tags"], [])
        self.assertEqual(len(self.call("GET", "/api/reviews")["reviews"]), 1)
        self.call("DELETE", f"/api/reviews/{review['id']}")

    def test_log_requires_existing_task_and_files_are_not_exposed(self):
        self.call("POST", "/api/logs", {"task_id": 999, "log_date": "2026-11-26",
                                        "minutes": 1, "content": "x"}, expect=404)
        for path in ("/server.py", "/data/diary.db", "/../server.py"):
            self.call("GET", path, expect=404)


if __name__ == "__main__":
    unittest.main()
