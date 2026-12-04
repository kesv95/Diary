"use strict";

const PRIORITY_LABEL = { high: "높음", medium: "보통", low: "낮음" };
const STATUS_LABEL = { in_progress: "진행 중", done: "완료" };

const $ = (selector) => document.querySelector(selector);
const taskForm = $("#task-form");
const filterForm = $("#filter-form");
const logForm = $("#log-form");
const reviewForm = $("#review-form");
const seeDate = $("#see-date");

/* ---------- Supabase 연결 (로그인 없음) ---------- */

function supabaseSettings() {
  const url = (window.DIARY_SUPABASE_URL || "").replace(/\/+$/, "");
  const key = window.DIARY_SUPABASE_ANON_KEY || "";
  if (!url || !key) throw new Error("Supabase 프로젝트 URL과 publishable(anon) key를 먼저 설정하세요.");
  return { url, key };
}

// DB가 거절한 이유(영문)를 화면에 보여 줄 말로 바꾼다.
function supabaseErrorMessage(data, status) {
  const message = data?.message || data?.msg || "";
  if (data?.code === "23505") return "그 날짜의 회고가 이미 있습니다. 기존 회고를 수정하세요.";
  if (data?.code === "23503") return "연결할 할 일을 찾을 수 없습니다.";
  if (data?.code === "23514") {
    if (message.includes('"reviews"')) return "회고 내용을 한 항목 이상 입력하세요.";
    return "입력값을 확인하세요. 필수 항목, 글자 수, 시작일과 마감일의 순서를 확인해 주세요.";
  }
  if (status === 401 || status === 403) return "DB 접근이 거절되었습니다. 키와 schema.sql 실행 여부를 확인하세요.";
  return message || `Supabase 요청에 실패했습니다. (${status})`;
}

/* ---------- 공통 ---------- */

// 브라우저 시간대 기준의 오늘 날짜 (toISOString은 UTC라 사용하지 않는다)
function formatDate(value) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

const today = () => formatDate(new Date());

// "YYYY-MM-DD"를 브라우저 시간대의 날짜로 바꾼다.
function parseDate(text) {
  const [year, month, day] = text.split("-").map(Number);
  return new Date(year, month - 1, day);
}

async function api(method, url, body) {
  if (window.DIARY_SUPABASE_URL) return supabaseApi(method, url, body);
  if (location.hostname === "kesv95.github.io") throw new Error("Supabase 프로젝트 설정이 아직 연결되지 않았습니다.");
  const options = { method, headers: {} };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `요청 실패 (${response.status})`);
  return data;
}

const TASK_SORTS = {
  due_asc: ["마감일 빠른 순", "마감일 없음은 맨 뒤 → 우선순위 높은 순 → 먼저 만든 순"],
  due_desc: ["마감일 늦은 순", "마감일 없음은 맨 뒤 → 우선순위 높은 순 → 먼저 만든 순"],
  priority_desc: ["우선순위 높은 순", "마감일 빠른 순(없음은 뒤) → 먼저 만든 순"],
  priority_asc: ["우선순위 낮은 순", "마감일 빠른 순(없음은 뒤) → 먼저 만든 순"],
  estimate_asc: ["예상 시간 짧은 순", "예상 시간 없음은 맨 뒤 → 먼저 만든 순"],
  estimate_desc: ["예상 시간 긴 순", "예상 시간 없음은 맨 뒤 → 먼저 만든 순"],
  created_desc: ["최근 만든 순", ""],
  created_asc: ["먼저 만든 순", ""],
};
const PRIORITY_ORDER = { high: 1, medium: 2, low: 3 };

async function supabaseRequest(table, query = "", method = "GET", body) {
  const { url, key } = supabaseSettings();
  const headers = { apikey: key };
  // 예전 형식의 anon key(JWT)만 Authorization에도 넣는다. 새 publishable key는 apikey로만 보낸다.
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (["POST", "PATCH"].includes(method)) headers.Prefer = "return=representation";
  const response = await fetch(`${url}/rest/v1/${table}${query}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(supabaseErrorMessage(data, response.status));
  return data;
}

function orderTasks(tasks, sort) {
  const nullLast = (a, b, direction = 1) => a == null ? (b == null ? 0 : 1) : b == null ? -1 : (a < b ? -direction : a > b ? direction : 0);
  const idAsc = (a, b) => a.id - b.id;
  const due = (a, b, dir = 1) => nullLast(a.due_date, b.due_date, dir) || PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || idAsc(a, b);
  const cmp = {
    due_asc: (a, b) => due(a, b), due_desc: (a, b) => due(a, b, -1),
    priority_desc: (a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || due(a, b),
    priority_asc: (a, b) => PRIORITY_ORDER[b.priority] - PRIORITY_ORDER[a.priority] || due(a, b),
    estimate_asc: (a, b) => nullLast(a.estimate_minutes, b.estimate_minutes) || idAsc(a, b),
    estimate_desc: (a, b) => nullLast(a.estimate_minutes, b.estimate_minutes, -1) || idAsc(a, b),
    created_desc: (a, b) => b.id - a.id, created_asc: idAsc,
  }[sort] || ((a, b) => due(a, b));
  return [...tasks].sort(cmp);
}

async function supabaseTasks(query) {
  const [tasks, logs] = await Promise.all([
    supabaseRequest("tasks", "?select=*&order=id.asc"),
    supabaseRequest("do_logs", "?select=task_id,minutes"),
  ]);
  const actual = new Map();
  for (const log of logs) actual.set(log.task_id, (actual.get(log.task_id) || 0) + log.minutes);
  const all = tasks.map((task) => ({ ...task, actual_minutes: actual.get(task.id) || 0, tags: task.tags || [] }));
  const todayValue = query.get("today") || today();
  const needle = (query.get("q") || "").toLocaleLowerCase();
  let filtered = all.filter((task) => {
    if (needle && ![task.title, task.notes, ...task.tags].some((value) => (value || "").toLocaleLowerCase().includes(needle))) return false;
    if (query.has("status") && task.status !== query.get("status")) return false;
    if (query.has("priority") && task.priority !== query.get("priority")) return false;
    if (query.has("tag") && !task.tags.includes(query.get("tag"))) return false;
    const due = query.get("due");
    if (due === "none" && task.due_date) return false;
    if (due === "today" && task.due_date !== todayValue) return false;
    if (due === "overdue" && !(task.due_date && task.due_date < todayValue && task.status !== "done")) return false;
    if (due === "week") {
      const end = new Date(`${todayValue}T00:00:00`); end.setDate(end.getDate() + 6);
      if (!(task.due_date && task.due_date >= todayValue && task.due_date <= formatDate(end))) return false;
    }
    return true;
  });
  const sort = query.get("sort") || "due_asc";
  filtered = orderTasks(filtered, sort);
  return {
    tasks: filtered, total: all.length, tags: [...new Set(all.flatMap((task) => task.tags))].sort(),
    sort: { key: sort, label: TASK_SORTS[sort]?.[0] || TASK_SORTS.due_asc[0], detail: TASK_SORTS[sort]?.[1] || TASK_SORTS.due_asc[1] },
    sort_options: Object.entries(TASK_SORTS).map(([key, value]) => ({ key, label: value[0] })),
  };
}

async function supabaseLogs(date) {
  const query = date ? `?select=*&log_date=eq.${encodeURIComponent(date)}&order=log_date.desc,id.desc` : "?select=*&order=log_date.desc,id.desc";
  const [logs, tasks] = await Promise.all([
    supabaseRequest("do_logs", query), supabaseRequest("tasks", "?select=id,title,estimate_minutes"),
  ]);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return logs.filter((log) => byId.has(log.task_id)).map((log) => ({
    ...log, task_title: byId.get(log.task_id).title, task_estimate_minutes: byId.get(log.task_id).estimate_minutes,
  }));
}

async function supabaseApi(method, rawUrl, body) {
  const requestUrl = new URL(rawUrl, location.origin);
  const parts = requestUrl.pathname.split("/").filter(Boolean);
  const resource = parts[1];
  const id = parts[2];
  const query = requestUrl.searchParams;
  if (method === "GET" && resource === "tasks") return supabaseTasks(query);
  if (method === "GET" && resource === "logs") return { logs: await supabaseLogs(query.get("date")) };
  if (method === "GET" && resource === "reviews") {
    return { reviews: await supabaseRequest("reviews", "?select=*&order=review_date.desc") };
  }
  if (method === "GET" && resource === "day") {
    const date = query.get("date");
    const [taskData, logs, reviews] = await Promise.all([
      supabaseTasks(new URLSearchParams({ due: "today", today: date, sort: "priority_desc" })),
      supabaseLogs(date),
      supabaseRequest("reviews", `?select=*&review_date=eq.${encodeURIComponent(date)}&limit=1`),
    ]);
    const planned = taskData.tasks;
    return {
      date, planned, logs, review: reviews[0] || null,
      totals: {
        planned_count: planned.length,
        done_count: planned.filter((task) => task.status === "done").length,
        estimate_minutes: planned.reduce((sum, task) => sum + (task.estimate_minutes || 0), 0),
        actual_minutes: logs.reduce((sum, log) => sum + log.minutes, 0),
      },
    };
  }
  const tables = { tasks: "tasks", logs: "do_logs", reviews: "reviews" };
  const table = tables[resource];
  if (!table) throw new Error("Supabase API 경로를 확인하세요.");
  if (method === "POST") {
    const rows = await supabaseRequest(table, "", "POST", body);
    const row = rows[0];
    if (resource === "tasks") return { ...row, actual_minutes: 0, tags: row.tags || [] };
    if (resource === "logs") return (await supabaseLogs(row.log_date)).find((log) => log.id === row.id);
    return row;
  }
  if (id && method === "PATCH") {
    const rows = await supabaseRequest(table, `?id=eq.${encodeURIComponent(id)}`, "PATCH", body);
    const row = rows[0];
    if (!row) throw new Error("기록을 찾을 수 없습니다.");
    if (resource === "tasks") {
      const task = (await supabaseTasks(new URLSearchParams({ sort: "created_asc" }))).tasks.find((item) => item.id === row.id);
      return task || row;
    }
    if (resource === "logs") return (await supabaseLogs(row.log_date)).find((log) => log.id === row.id);
    return row;
  }
  if (id && method === "DELETE") {
    await supabaseRequest(table, `?id=eq.${encodeURIComponent(id)}`, "DELETE");
    return { deleted: Number(id) };
  }
  throw new Error("지원하지 않는 Supabase 요청입니다.");
}

// 관리 창이 열려 있으면 책의 알림이 가려지므로 창 안에도 같은 알림을 보여 준다.
function showMessage(text, isError = false) {
  for (const element of [$("#message"), $("#manage-message")]) {
    element.textContent = text;
    element.className = isError ? "error" : "";
  }
}

// 실패하면 화면에 알린다. 저장에 실패한 경우 입력값은 그대로 남는다.
async function run(action, successText = "") {
  try {
    await action();
    showMessage(successText);
  } catch (error) {
    showMessage(error.message, true);
  }
}

// 사용자 입력은 항상 textContent로 넣는다. (innerHTML 사용 금지: XSS 방지)
function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function actions(...buttons) {
  const element = el("div", undefined, "actions");
  element.append(...buttons);
  return element;
}

function button(text, onClick, className) {
  const element = el("button", text, className);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}

function fillList(list, items, render, emptyText) {
  list.replaceChildren(...(items.length ? items.map(render) : [el("li", emptyText)]));
}

const minutesText = (value) => (value ? `${value}분` : "없음");

/* ---------- 폼의 생성/수정 모드 ---------- */

function startEdit(form, titleText, id, values) {
  form.reset();
  form.dataset.editId = id;
  for (const [name, value] of Object.entries(values)) {
    form.elements[name].value = value ?? "";
  }
  form.querySelector("legend").textContent = titleText;
  form.querySelector(".cancel").hidden = false;
  form.scrollIntoView({ block: "start" });
}

function endEdit(form) {
  const titles = { "task-form": "새 할 일", "log-form": "새 실행 기록", "review-form": "회고 작성" };
  delete form.dataset.editId;
  form.reset();
  form.querySelector("legend").textContent = titles[form.id];
  form.querySelector(".cancel").hidden = true;
  if (form === logForm) form.elements.log_date.value = today();
  if (form === reviewForm) form.elements.review_date.value = seeDate.value;
}

function bindForm(form, resource, readValues) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return; // 중복 저장 방지
    submit.disabled = true;
    const id = form.dataset.editId;
    run(async () => {
      await api(id ? "PATCH" : "POST", `/api/${resource}${id ? `/${id}` : ""}`, readValues());
      endEdit(form);
      await refresh();
    }, id ? "수정했습니다." : "저장했습니다.").finally(() => { submit.disabled = false; });
  });
  form.querySelector(".cancel").addEventListener("click", () => endEdit(form));
}

function remove(resource, id, question, form) {
  if (!window.confirm(question)) return;
  run(async () => {
    await api("DELETE", `/api/${resource}/${id}`);
    if (form.dataset.editId === String(id)) endEdit(form);
    await refresh();
  }, "삭제했습니다.");
}

const numberOrNull = (text) => (text.trim() === "" ? null : Number(text));

/* ---------- Plan ---------- */

function taskValues(form = taskForm) {
  const field = form.elements;
  return {
    title: field.title.value,
    notes: field.notes.value,
    start_date: field.start_date.value || null,
    due_date: field.due_date.value || null,
    priority: field.priority.value,
    tags: field.tags.value.split(",").map((tag) => tag.trim()).filter(Boolean),
    estimate_minutes: numberOrNull(field.estimate_minutes.value),
  };
}

function renderTask(task) {
  const item = el("li", undefined, task.status);
  item.dataset.id = task.id;
  item.dataset.priority = task.priority;
  item.append(el("strong", task.title, "title"));
  item.append(el("div",
    `${STATUS_LABEL[task.status]} · 우선순위 ${PRIORITY_LABEL[task.priority]}`
    + (task.start_date ? ` · 기간 ${task.start_date} ~ ${task.due_date}`
      : ` · 마감일 ${task.due_date || "없음"}`)
    + ` · 예상 ${minutesText(task.estimate_minutes)} · 실제 ${minutesText(task.actual_minutes)}`, "meta"));
  if (task.tags.length) item.append(el("div", task.tags.map((tag) => `#${tag}`).join(" "), "meta"));
  if (task.notes) item.append(el("div", task.notes, "pre"));

  const done = task.status === "done";
  item.append(actions(
    button(done ? "진행 중으로 되돌리기" : "완료", () => run(async () => {
      await api("PATCH", `/api/tasks/${task.id}`, { status: done ? "in_progress" : "done" });
      await refresh();
    }, done ? "진행 중으로 되돌렸습니다." : "완료했습니다.")),
    button("수정", () => startEdit(taskForm, "할 일 수정", task.id, {
      title: task.title,
      notes: task.notes,
      start_date: task.start_date,
      due_date: task.due_date,
      priority: task.priority,
      tags: task.tags.join(", "),
      estimate_minutes: task.estimate_minutes,
    })),
    button("실행 기록 추가", () => {
      endEdit(logForm);
      logForm.elements.task_id.value = task.id;
      showTab("do");
    }),
    button("삭제", () => remove("tasks", task.id,
      `'${task.title}' 할 일을 삭제할까요?\n연결된 태그와 실행 기록도 함께 삭제됩니다.`, taskForm), "danger"),
  ));
  return item;
}

function setOptions(select, options, selected) {
  select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
  select.value = selected;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

let latestTaskRequest = 0;

async function loadTasks() {
  const request = ++latestTaskRequest;
  const params = new URLSearchParams({ today: today() });
  for (const [name, value] of new FormData(filterForm)) {
    if (value) params.set(name, value);
  }
  const data = await api("GET", `/api/tasks?${params}`);
  if (request !== latestTaskRequest) return; // 늦게 도착한 이전 검색 결과는 버린다

  const tagSelect = filterForm.elements.tag;
  const selectedTag = tagSelect.value;
  setOptions(tagSelect, [["", "전체"], ...data.tags.map((tag) => [tag, tag])], selectedTag);
  setOptions(filterForm.elements.sort,
    data.sort_options.map((option) => [option.key, option.label]), data.sort.key);

  $("#task-summary").textContent =
    `전체 ${data.total}건 중 ${data.tasks.length}건 표시 · 정렬: ${data.sort.label}`
    + (data.sort.detail ? ` (같거나 비어 있으면: ${data.sort.detail})` : "");
  fillList($("#task-list"), data.tasks, renderTask,
    data.total ? "조건에 맞는 할 일이 없습니다." : "아직 할 일이 없습니다.");

  // 선택한 태그가 사라졌다면 '전체'로 바뀐 조건으로 다시 조회한다.
  if (selectedTag && tagSelect.value !== selectedTag) await loadTasks();
}

/* ---------- Do ---------- */

// 실행 기록의 선택 목록은 Plan 화면의 필터와 무관하게 모든 할 일을 보여준다.
async function loadTaskOptions() {
  const data = await api("GET", "/api/tasks?sort=created_desc");
  calendarData.tasks = data.tasks;
  renderCalendar();
  const select = logForm.elements.task_id;
  setOptions(select, [["", "할 일을 선택하세요"], ...data.tasks.map(
    (task) => [String(task.id), `${task.title} (${STATUS_LABEL[task.status]})`])], select.value);
}

function logValues(form = logForm) {
  const field = form.elements;
  return {
    task_id: numberOrNull(field.task_id.value),
    log_date: field.log_date.value,
    minutes: numberOrNull(field.minutes.value),
    content: field.content.value,
  };
}

function renderLog(log) {
  const item = el("li");
  item.append(el("strong", log.task_title));
  item.append(el("div",
    `${log.log_date} · 실제 ${log.minutes}분 (이 할 일의 예상 ${minutesText(log.task_estimate_minutes)})`, "meta"));
  item.append(el("div", log.content, "pre"));
  item.append(actions(
    button("수정", () => {
      showTab("do");
      startEdit(logForm, "실행 기록 수정", log.id, {
        task_id: log.task_id, log_date: log.log_date, minutes: log.minutes, content: log.content,
      });
    }),
    button("삭제", () => remove("logs", log.id, "이 실행 기록을 삭제할까요?", logForm), "danger"),
  ));
  return item;
}

async function loadLogs() {
  const data = await api("GET", "/api/logs");
  calendarData.logs = data.logs;
  renderCalendar();
  fillList($("#log-list"), data.logs, renderLog, "아직 실행 기록이 없습니다.");
}

/* ---------- See ---------- */

function reviewValues(form = reviewForm) {
  const field = form.elements;
  return {
    review_date: field.review_date.value,
    good: field.good.value,
    problem: field.problem.value,
    next_action: field.next_action.value,
  };
}

function renderPlanned(task) {
  return el("li",
    `[${STATUS_LABEL[task.status]}] ${task.title} · 예상 ${minutesText(task.estimate_minutes)}`
    + ` · 누적 실제 ${minutesText(task.actual_minutes)}`, task.status);
}

function renderReview(review) {
  const item = el("li");
  item.append(el("strong", review.review_date));
  for (const [label, text] of [
    ["잘한 점", review.good], ["아쉬운 점", review.problem], ["다음 행동", review.next_action],
  ]) {
    if (text) item.append(el("div", `${label}: ${text}`, "pre"));
  }
  item.append(actions(
    button("수정", () => {
      startEdit(reviewForm, "회고 수정", review.id, {
        review_date: review.review_date, good: review.good,
        problem: review.problem, next_action: review.next_action,
      });
    }),
    button("계획·실행 보기", () => run(async () => {
      seeDate.value = review.review_date;
      if (!reviewForm.dataset.editId) reviewForm.elements.review_date.value = seeDate.value;
      await loadDay();
      seeDate.scrollIntoView({ block: "start" });
    })),
    button("삭제", () => remove("reviews", review.id,
      `${review.review_date} 회고를 삭제할까요?`, reviewForm), "danger"),
  ));
  return item;
}

let latestDayRequest = 0;

async function loadDay() {
  if (!seeDate.value) return;
  const request = ++latestDayRequest;
  const data = await api("GET", `/api/day?date=${encodeURIComponent(seeDate.value)}`);
  if (request !== latestDayRequest) return;
  const totals = data.totals;
  $("#day-totals").textContent =
    `계획 ${totals.planned_count}건 중 완료 ${totals.done_count}건`
    + ` · 마감 계획의 예상 합계 ${totals.estimate_minutes}분`
    + ` · 이 날 실행 합계 ${totals.actual_minutes}분`;
  fillList($("#day-planned"), data.planned, renderPlanned, "이 날이 마감인 할 일이 없습니다.");
  fillList($("#day-logs"), data.logs,
    (log) => el("li", `${log.task_title} · ${log.minutes}분 · ${log.content}`, "pre"),
    "이 날의 실행 기록이 없습니다.");
}

async function loadReviews() {
  const data = await api("GET", "/api/reviews");
  calendarData.reviews = data.reviews;
  renderCalendar();
  fillList($("#review-list"), data.reviews, renderReview, "아직 회고가 없습니다.");
}

/* ---------- 달력 ---------- */

// 화면의 필터와 무관한 전체 데이터. 각 목록을 불러올 때 함께 갱신된다.
const calendarData = { tasks: [], logs: [], reviews: [] };
let selectedDate = today();
let shownMonth = parseDate(`${selectedDate.slice(0, 7)}-01`);

function dayInfo(date) {
  return {
    tasks: calendarData.tasks.filter((task) => task.due_date === date),
    logs: calendarData.logs.filter((log) => log.log_date === date),
    review: calendarData.reviews.find((review) => review.review_date === date),
  };
}

/* ----- 여러 날 계획: 시작일부터 마감일까지 이어지는 선 ----- */

const MAX_LANES = 3; // 한 칸에 보여 주는 선의 줄 수. 더 겹치면 "+n"으로 알린다.
const SPAN_COLORS = ["#8c3b24", "#35597d", "#56702c", "#74466f", "#9a6a0c"];

const covers = (task, date) =>
  Boolean(task.start_date) && task.start_date <= date && date <= task.due_date;

// 그 날에 해당하는 계획: 마감일이 그 날이거나, 기간이 그 날을 지나는 것
const plansOn = (date) =>
  calendarData.tasks.filter((task) => task.due_date === date || covers(task, date));

const shortDate = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;

/* 한국 공휴일: 고정일과 Intl 중국 음력 달력을 이용해 설·부처님오신날·추석을 계산한다. */
const lunarDateFormatter = new Intl.DateTimeFormat("en-u-ca-chinese", {
  month: "numeric", day: "numeric", timeZone: "Asia/Seoul",
});
const holidayCache = new Map();

function holidayMapForYear(year) {
  if (holidayCache.has(year)) return holidayCache.get(year);
  const holidays = new Map();
  const addHoliday = (date, name, rule = "") => {
    const holiday = holidays.get(date) || { names: [], rules: [] };
    if (!holiday.names.includes(name)) holiday.names.push(name);
    if (rule && !holiday.rules.includes(rule)) holiday.rules.push(rule);
    holidays.set(date, holiday);
  };
  const fixed = [
    [1, 1, "신정", ""],
    [3, 1, "삼일절", "weekend"],
    [5, 5, "어린이날", "weekend"],
    [6, 6, "현충일", ""],
    [8, 15, "광복절", "weekend"],
    [10, 3, "개천절", "weekend"],
    [10, 9, "한글날", "weekend"],
    [12, 25, "성탄절", "weekend"],
  ];
  if (year >= 2026) {
    fixed.push([5, 1, "근로자의 날", "weekend"]);
    fixed.push([7, 17, "제헌절", "weekend"]);
  }
  for (const [month, day, name, rule] of fixed) {
    addHoliday(formatDate(new Date(year, month - 1, day)), name, rule);
  }

  const lunarParts = (date) => {
    const instant = new Date(`${date}T12:00:00+09:00`);
    const parts = lunarDateFormatter.formatToParts(instant);
    const month = parts.find((part) => part.type === "month")?.value || "";
    const day = Number(parts.find((part) => part.type === "day")?.value);
    return { month: Number.parseInt(month, 10), leapMonth: month.includes("bis"), day };
  };
  const shiftDate = (date, amount) => {
    const shifted = parseDate(date);
    shifted.setDate(shifted.getDate() + amount);
    return formatDate(shifted);
  };
  const daysInYear = new Date(year, 1, 29).getMonth() === 1 ? 366 : 365;
  for (let dayOfYear = 0; dayOfYear < daysInYear; dayOfYear += 1) {
    const date = formatDate(new Date(year, 0, dayOfYear + 1));
    const { month, leapMonth, day } = lunarParts(date);
    if (leapMonth) continue;
    if (month === 1 && day === 1) {
      addHoliday(shiftDate(date, -1), "설날 전날", "lunar");
      addHoliday(date, "설날", "lunar");
      addHoliday(shiftDate(date, 1), "설날 다음 날", "lunar");
    } else if (month === 4 && day === 8) {
      addHoliday(date, "부처님오신날", "weekend");
    } else if (month === 8 && day === 14) {
      addHoliday(date, "추석 전날", "lunar");
      addHoliday(shiftDate(date, 1), "추석", "lunar");
      addHoliday(shiftDate(date, 2), "추석 다음 날", "lunar");
    }
  }

  // 주말과 다른 공휴일과의 중복에 따른 대체공휴일을 표시한다.
  const originalHolidays = [...holidays.entries()];
  for (const [date, holiday] of originalHolidays) {
    const weekday = parseDate(date).getDay();
    const weekendSubstitute = holiday.rules.includes("weekend") && (weekday === 0 || weekday === 6);
    const lunarSundaySubstitute = holiday.rules.includes("lunar") && weekday === 0;
    const overlapSubstitute = holiday.names.length > 1 && holiday.rules.length > 0
      && weekday !== 0 && weekday !== 6;
    if (!weekendSubstitute && !lunarSundaySubstitute && !overlapSubstitute) continue;

    let substitute = parseDate(date);
    substitute.setDate(substitute.getDate() + 1);
    while (holidays.has(formatDate(substitute)) || substitute.getDay() === 0 || substitute.getDay() === 6) {
      substitute.setDate(substitute.getDate() + 1);
    }
    addHoliday(formatDate(substitute), "대체공휴일");
  }

  holidayCache.set(year, holidays);
  return holidays;
}

function holidayFor(date) {
  const year = Number(date.slice(0, 4));
  const holiday = holidayMapForYear(year).get(date)
    || holidayMapForYear(year - 1).get(date)
    || holidayMapForYear(year + 1).get(date);
  if (!holiday) return null;
  const name = holiday.names.join(" · ");
  const lastName = holiday.names[holiday.names.length - 1];
  const labels = {
    "설날 전날": "설 전날",
    "설날 다음 날": "설 다음날",
    "추석 전날": "추석 전날",
    "추석 다음 날": "추석 다음날",
    "부처님오신날": "부처님",
    "근로자의 날": "근로자의 날",
    "대체공휴일": "대체휴일",
  };
  return { name, label: labels[lastName] || lastName };
}

// 한 주(날짜 7개)에서 선마다 줄 번호를 정한다. 같은 계획은 주 안에서 같은 줄을 써야 이어져 보인다.
function weekLanes(week) {
  const spans = calendarData.tasks
    .filter((task) => task.start_date && task.start_date <= week[6] && task.due_date >= week[0])
    .sort((a, b) => a.start_date.localeCompare(b.start_date)
      || b.due_date.localeCompare(a.due_date) || a.id - b.id);
  const ends = []; // 줄마다 마지막으로 차지한 날짜
  return spans.map((task) => {
    const from = task.start_date > week[0] ? task.start_date : week[0];
    let lane = ends.findIndex((end) => end < from);
    if (lane < 0) lane = ends.length;
    ends[lane] = task.due_date;
    return { task, lane };
  });
}

// 날짜 칸 하나에 들어갈 선 조각들. 아래 줄의 위치를 맞추려고 빈 줄도 만든다.
function spanLanes(date, lanes) {
  const here = lanes.filter(({ task }) => covers(task, date));
  const shown = here.filter(({ lane }) => lane < MAX_LANES);
  const rows = Math.max(0, ...shown.map(({ lane }) => lane + 1));
  const elements = Array.from({ length: rows }, (_, row) => {
    const slot = el("span", undefined, "span-lane");
    const found = shown.find(({ lane }) => lane === row);
    if (found) {
      const { task } = found;
      slot.classList.add("filled");
      if (task.start_date === date) slot.classList.add("span-start");
      if (task.due_date === date) slot.classList.add("span-end");
      if (task.status === "done") slot.classList.add("span-done");
      slot.style.setProperty("--span-color", SPAN_COLORS[task.id % SPAN_COLORS.length]);
      slot.title = `${task.title} (${shortDate(task.start_date)} ~ ${shortDate(task.due_date)})`;
    }
    return slot;
  });
  return { elements, titles: here.map(({ task }) => task.title), hidden: here.length - shown.length };
}

function renderDayCell(date, lanes) {
  const value = parseDate(date);
  const { tasks, logs, review } = dayInfo(date);
  const done = tasks.filter((task) => task.status === "done").length;
  const minutes = logs.reduce((sum, log) => sum + log.minutes, 0);

  // 날짜 칸의 어디를 눌러도 무엇을 할지(작성·수정·삭제) 고르는 창이 열린다.
  const cell = button("", () => {
    selectDate(date);
    openActions(date);
  }, "cal-cell");
  cell.dataset.date = date;
  if (value.getMonth() !== shownMonth.getMonth()) cell.classList.add("outside");
  if (value.getDay() === 0) cell.classList.add("sunday");
  if (value.getDay() === 6) cell.classList.add("saturday");
  if (date === today()) cell.classList.add("today");
  cell.setAttribute("aria-pressed", String(date === selectedDate));

  const description = [`${value.getMonth() + 1}월 ${value.getDate()}일`];
  cell.append(el("span", String(value.getDate()), "cal-number"));
  const holiday = holidayFor(date);
  if (holiday) {
    cell.classList.add("holiday");
    cell.title = holiday.name;
    cell.append(el("span", holiday.label, "cal-holiday"));
    description.push(`공휴일 ${holiday.name}`);
  }
  const spans = spanLanes(date, lanes);
  cell.append(...spans.elements);
  if (spans.hidden) cell.append(el("span", `+${spans.hidden}`, "span-more"));
  if (spans.titles.length) {
    description.push(`여러 날 계획 ${spans.titles.length}건: ${spans.titles.join(", ")}`);
  }
  const mark = (kind, label, text, spoken) => {
    const element = el("span", undefined, `mark ${kind}`);
    element.append(el("span", label, "mark-label"), el("span", text));
    cell.append(element);
    description.push(spoken);
  };
  if (tasks.length) {
    mark("plan", "계획 ", `${done}/${tasks.length}`, `계획 ${tasks.length}건 중 완료 ${done}건`);
  }
  if (logs.length) mark("do", "실행 ", `${minutes}분`, `실행 ${minutes}분`);
  if (review) mark("see", "", "회고", "회고 있음");
  cell.setAttribute("aria-label", description.join(", "));
  return cell;
}

function renderCalendar() {
  const year = shownMonth.getFullYear();
  const month = shownMonth.getMonth();
  $("#cal-title").textContent = `${year}년 ${month + 1}월`;

  // 1일이 속한 주의 일요일부터, 말일이 속한 주의 토요일까지
  const lead = new Date(year, month, 1).getDay();
  const length = new Date(year, month + 1, 0).getDate();
  const count = Math.ceil((lead + length) / 7) * 7;
  const grid = $("#cal-grid");
  const focused = grid.contains(document.activeElement) ? document.activeElement.dataset.date : null;
  const dates = Array.from({ length: count },
    (_, index) => formatDate(new Date(year, month, 1 - lead + index)));
  const lanes = [];
  for (let first = 0; first < count; first += 7) lanes.push(weekLanes(dates.slice(first, first + 7)));
  grid.replaceChildren(...dates.map(
    (date, index) => renderDayCell(date, lanes[Math.floor(index / 7)])));
  if (focused) grid.querySelector(`[data-date="${focused}"]`)?.focus();

  stackPastMonths();
  updateEdges();
}

// 지금까지 펼쳐 본 가장 이른 달부터, 보고 있는 달 앞까지가 왼쪽에 쌓인 달력 장이다.
let firstSeenMonth = null;

function stackPastMonths() {
  if (!firstSeenMonth || shownMonth < firstSeenMonth) firstSeenMonth = shownMonth;
  const labels = [];
  for (let month = firstSeenMonth; month < shownMonth;
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1)) {
    labels.push(`${month.getFullYear()}년 ${month.getMonth() + 1}월`);
  }
  PageTurn.setLeaves("month", labels);
}

function showMonthOf(date) {
  shownMonth = parseDate(`${date.slice(0, 7)}-01`);
}

// 보이는 달이 바뀌면 책장 한 장을 넘기고, 같은 달이면 바로 다시 그린다.
function turnCalendar(month, update) {
  const difference = month - shownMonth;
  const apply = () => {
    shownMonth = month;
    update();
  };
  if (difference === 0) apply();
  else PageTurn.turn(difference > 0 ? "next" : "prev", apply);
}

function selectDate(date) {
  turnCalendar(parseDate(`${date.slice(0, 7)}-01`), () => {
    selectedDate = date;
    renderCalendar();
  });
  $(`#cal-grid [data-date="${date}"]`)?.focus({ preventScroll: true });
}

$("#cal-today").addEventListener("click", () => {
  selectDate(today());
});

/* ---------- 달력 일정의 작성·수정·삭제 창 ---------- */

const entryDialog = $("#entry-dialog");
const KIND_LABEL = { task: "계획", log: "실행", review: "회고" };

// 날짜 메모는 모달 대화상자가 아니라 책의 오른쪽 페이지 안에서 펼친다.
const memoSheet = document.createElement("div");
memoSheet.className = "memo-sheet";
memoSheet.append(...entryDialog.childNodes);
entryDialog.replaceChildren(memoSheet);
$(".page").append(entryDialog);
window.dispatchEvent(new Event("memo-sheet-ready"));
let memoClosing = false;
let memoOpener = null;

function openEntryMemo() {
  memoClosing = false;
  entryDialog.hidden = false;
  entryDialog.setAttribute("aria-hidden", "false");
  window.gsap?.killTweensOf(memoSheet);
  window.gsap?.set(memoSheet, { clearProps: "transform,opacity,visibility,clipPath" });
  memoSheet.style.setProperty("--roll", "0");
  entryDialog.style.backgroundColor = "rgba(38, 25, 13, 0.1)";
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    window.playMemoUnroll?.();
  }
}

function closeEntryMemo() {
  if (entryDialog.hidden || memoClosing) return;
  if (!window.gsap || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    entryDialog.hidden = true;
    entryDialog.setAttribute("aria-hidden", "true");
    memoOpener?.focus({ preventScroll: true });
    return;
  }
  memoClosing = true;
  window.cancelMemoUnroll?.();
  gsap.killTweensOf([memoSheet, entryDialog]);
  gsap.timeline({ onComplete: () => {
      memoSheet.style.setProperty("--roll", "0");
      entryDialog.hidden = true;
      entryDialog.setAttribute("aria-hidden", "true");
      memoClosing = false;
      memoOpener?.focus({ preventScroll: true });
    } })
    .to(memoSheet, {
      x: Math.max(120, $(".page").clientWidth * 0.2),
      scaleX: 0.08,
      rotationY: 55,
      autoAlpha: 0,
      "--roll": 1,
      duration: 0.32,
      ease: "power2.in",
    })
    .to(entryDialog, { backgroundColor: "rgba(38, 25, 13, 0)", duration: 0.22 }, "<");
}

entryDialog.addEventListener("click", (event) => {
  if (event.target === entryDialog) closeEntryMemo();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !entryDialog.hidden) {
    event.preventDefault();
    closeEntryMemo();
  }
});

// 일정 종류별로 다른 것만 모아 둔다.
const ENTRY_TYPES = {
  task: {
    resource: "tasks",
    form: $("#entry-task"),
    mainForm: taskForm,
    dateField: "due_date",
    read: (form) => ({ ...taskValues(form), status: form.elements.status.value }),
    find: (id) => calendarData.tasks.find((task) => task.id === id),
    fill: (task) => ({
      title: task.title, notes: task.notes, start_date: task.start_date,
      due_date: task.due_date, status: task.status,
      priority: task.priority, tags: task.tags.join(", "), estimate_minutes: task.estimate_minutes,
    }),
    question: (task) =>
      `'${task.title}' 할 일을 삭제할까요?\n연결된 태그와 실행 기록도 함께 삭제됩니다.`,
  },
  log: {
    resource: "logs",
    form: $("#entry-log"),
    mainForm: logForm,
    dateField: "log_date",
    read: logValues,
    find: (id) => calendarData.logs.find((log) => log.id === id),
    fill: (log) => ({
      task_id: log.task_id, log_date: log.log_date, minutes: log.minutes, content: log.content,
    }),
    question: () => "이 실행 기록을 삭제할까요?",
  },
  review: {
    resource: "reviews",
    form: $("#entry-review"),
    mainForm: reviewForm,
    dateField: "review_date",
    read: reviewValues,
    find: (id) => calendarData.reviews.find((review) => review.id === id),
    fill: (review) => ({
      review_date: review.review_date, good: review.good,
      problem: review.problem, next_action: review.next_action,
    }),
    question: (review) => `${review.review_date} 회고를 삭제할까요?`,
  },
};

// 그 날짜에 등록된 일정들. kind를 주면 그 종류만.
function entriesOf(date, kind) {
  const { logs, review } = dayInfo(date);
  return [
    ...plansOn(date).map((task) => ({
      kind: "task", id: task.id,
      text: `계획 · [${STATUS_LABEL[task.status]}] ${task.title}`
        + (task.start_date ? ` (${shortDate(task.start_date)} ~ ${shortDate(task.due_date)})` : ""),
    })),
    ...logs.map((log) => ({
      kind: "log", id: log.id, text: `실행 · ${log.task_title} (${log.minutes}분) ${log.content}`,
    })),
    ...(review ? [{
      kind: "review", id: review.id,
      text: `회고 · ${review.good || review.problem || review.next_action}`,
    }] : []),
  ].filter((entry) => !kind || entry.kind === kind);
}

// mode: "update"면 눌러서 수정 창을 열고, "delete"면 눌러서 삭제한다.
function renderEntry(entry, mode) {
  const item = el("li");
  const remove = mode === "delete";
  const open = button(entry.text,
    () => (remove ? deleteEntry(entry.kind, entry.id) : openEntry(entry.kind, entry.id)),
    remove ? "cal-entry remove" : "cal-entry");
  open.title = remove ? "눌러서 삭제" : "눌러서 수정";
  item.append(open);
  return item;
}

// actions: 작업 고르기, entries + mode: 고를 일정 목록, form: 입력 폼, createKind: 새로 쓰기에서 고른 종류
function showDialog(title, {
  actions = false, form = null, entries = [], mode = null, createKind = null, note = "",
} = {}) {
  $("#entry-title").textContent = title;
  memoSheet.classList.toggle("has-entry-form", Boolean(form));
  $("#entry-actions").hidden = !actions;
  for (const type of Object.values(ENTRY_TYPES)) type.form.hidden = type.form !== form;
  $("#entry-list").replaceChildren(...entries.map((entry) => renderEntry(entry, mode)));
  $("#entry-list").hidden = entries.length === 0;
  $("#entry-kinds").hidden = !createKind;
  for (const tab of document.querySelectorAll("#entry-kinds button")) {
    tab.setAttribute("aria-pressed", String(tab.dataset.kind === createKind));
  }
  $("#entry-note").textContent = note;
  $("#entry-back").hidden = actions;
  $(".entry-list-close").hidden = Boolean(form);
  $("#entry-error").textContent = "";
  if (entryDialog.hidden || memoClosing) {
    memoOpener = document.activeElement;
    openEntryMemo();
  }
}

// 같은 폼을 새로 쓰기와 수정에 함께 쓴다. id가 있으면 수정, 없으면 새로 쓰기다.
function setFormMode(type, id) {
  if (id) type.form.dataset.editId = id;
  else delete type.form.dataset.editId;
  const submit = type.form.querySelector('[type="submit"]');
  submit.textContent = id ? "수정 저장" : "저장";
  submit.disabled = false;
}

function fillTaskSelect(select, selected) {
  setOptions(select, [["", "할 일을 선택하세요"],
    ...calendarData.tasks.map((task) => [String(task.id), task.title])], selected);
}

function fillEntryForm(kind, item) {
  const type = ENTRY_TYPES[kind];
  type.form.reset();
  if (kind === "log") fillTaskSelect(type.form.elements.task_id, String(item.task_id));
  for (const [name, value] of Object.entries(type.fill(item))) {
    type.form.elements[name].value = value ?? "";
  }
  setFormMode(type, item.id);
}

/* ----- 날짜를 누른 뒤: 작업 고르기 → 작성·수정·삭제 ----- */

let actionDate = selectedDate; // 창이 다루는 날짜

const dayTitle = (date) => parseDate(date).toLocaleDateString("ko-KR",
  { month: "long", day: "numeric", weekday: "long" });

function openActions(date) {
  actionDate = date;
  const count = entriesOf(date).length;
  for (const action of ["update", "delete"]) {
    $(`#entry-actions [data-action="${action}"]`).disabled = count === 0;
  }
  showDialog(dayTitle(date), {
    actions: true,
    note: count ? `이 날의 일정 ${count}건`
      : "이 날은 등록된 일정이 없어 새로 작성만 할 수 있습니다.",
  });
  $('#entry-actions [data-action="create"]').focus();
}

// 새로 작성을 고를 때 한 번만 폼을 비운다. 종류를 바꿔 오가도 쓰던 글은 남는다.
function openCreate(date) {
  for (const type of Object.values(ENTRY_TYPES)) {
    type.form.reset();
    setFormMode(type, null);
    type.form.elements[type.dateField].value = date;
  }
  // 시작일도 누른 날짜로 채운다. 마감일만 뒤로 바꾸면 여러 날 계획이 된다. (같은 날이면 하루 일정)
  ENTRY_TYPES.task.form.elements.start_date.value = date;
  // 그 날의 계획이 하나뿐이면 실행 기록의 대상으로 미리 고른다.
  const due = plansOn(date);
  fillTaskSelect(ENTRY_TYPES.log.form.elements.task_id, due.length === 1 ? String(due[0].id) : "");
  showCreate("task");
}

// 수정·삭제할 일정을 고르는 목록
function openPicker(date, mode) {
  const word = mode === "delete" ? "삭제" : "수정";
  showDialog(`${dayTitle(date)} · ${word}`, {
    entries: entriesOf(date), mode, note: `${word}할 일정을 고르세요.`,
  });
  $("#entry-list button")?.focus();
}

function showCreate(kind) {
  const type = ENTRY_TYPES[kind];
  let note = "";
  if (kind === "review") {
    const existing = dayInfo(actionDate).review;
    if (existing) {
      // 회고는 하루에 하나이므로, 이미 있으면 그 회고를 고친다.
      if (type.form.dataset.editId !== String(existing.id)) fillEntryForm("review", existing);
      note = "이 날의 회고가 이미 있어 그 내용을 수정합니다. 회고는 하루에 하나입니다.";
    }
  }
  const noTask = kind === "log" && calendarData.tasks.length === 0;
  if (noTask) note = "실행 기록을 연결할 계획이 없습니다. '새 계획'에서 먼저 만들어 주세요.";

  showDialog(`${dayTitle(actionDate)} · 새로 작성`, { form: type.form, createKind: kind, note });
  type.form.querySelector('[type="submit"]').disabled = noTask;
  // 날짜는 이미 채워져 있으므로 바로 입력할 칸에 커서를 둔다.
  const fields = type.form.elements;
  const first = { task: fields.title, log: fields.task_id?.value ? fields.minutes : fields.task_id,
    review: fields.good }[kind];
  first.focus();
}

for (const tab of document.querySelectorAll("#entry-kinds button")) {
  tab.addEventListener("click", () => showCreate(tab.dataset.kind));
}

for (const choice of document.querySelectorAll("#entry-actions button")) {
  choice.addEventListener("click", () => {
    const { action } = choice.dataset;
    if (action === "create") openCreate(actionDate);
    else openPicker(actionDate, action);
  });
}
$("#entry-back").addEventListener("click", () => openActions(actionDate));

function openEntry(kind, id) {
  const item = ENTRY_TYPES[kind].find(id);
  if (!item) return;
  fillEntryForm(kind, item);
  showDialog(`${KIND_LABEL[kind]} 수정`, { form: ENTRY_TYPES[kind].form });
}

let deleting = false;

async function deleteEntry(kind, id) {
  const type = ENTRY_TYPES[kind];
  const item = type.find(id);
  if (deleting || !item || !window.confirm(type.question(item))) return;
  deleting = true;
  try {
    await api("DELETE", `/api/${type.resource}/${id}`);
    // 아래 화면에서 같은 항목을 수정 중이었다면 닫는다.
    if (type.mainForm.dataset.editId === String(id)) endEdit(type.mainForm);
    await refresh();
    closeEntryMemo();
    showMessage("삭제했습니다.");
  } catch (error) {
    $("#entry-error").textContent = error.message;
  } finally {
    deleting = false;
  }
}

// 저장: 처리 중에는 버튼을 잠그고, 실패하면 창 안에 이유를 보여 준다.
async function changeEntry(type, action, successText) {
  const buttons = type.form.querySelectorAll("button");
  if (buttons[0].disabled) return; // 중복 저장 방지
  buttons.forEach((element) => { element.disabled = true; });
  try {
    const id = type.form.dataset.editId;
    await action(`/api/${type.resource}${id ? `/${id}` : ""}`);
    // 아래 화면에서 같은 항목을 수정 중이었다면, 예전 내용으로 덮어쓰지 않도록 닫는다.
    if (id && type.mainForm.dataset.editId === id) endEdit(type.mainForm);
    await refresh();
    closeEntryMemo();
    showMessage(successText);
  } catch (error) {
    $("#entry-error").textContent = error.message;
  } finally {
    buttons.forEach((element) => { element.disabled = false; });
  }
}

for (const type of Object.values(ENTRY_TYPES)) {
  type.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = type.read(type.form);
    const editing = Boolean(type.form.dataset.editId);
    changeEntry(type, async (url) => {
      await api(editing ? "PATCH" : "POST", url, values);
      // 다른 날짜로 저장했다면 달력도 그 날짜를 보여 준다.
      const date = values[type.dateField];
      if (date && date !== selectedDate) {
        selectedDate = date;
        showMonthOf(date);
      }
    }, editing ? "수정했습니다." : "저장했습니다.");
  });
}
for (const close of entryDialog.querySelectorAll(".entry-close")) {
  close.addEventListener("click", closeEntryMemo);
}

/* ---------- 관리 창 ---------- */

const manageDialog = $("#manage-dialog");

$("#manage-open").addEventListener("click", () => {
  showMessage("");
  manageDialog.showModal();
  $(".manage-body").scrollTop = 0;
});
$("#manage-close").addEventListener("click", () => manageDialog.close());
for (const tab of document.querySelectorAll(".manage-tabs button")) {
  tab.addEventListener("click", () => {
    showMessage("");
    showTab(tab.dataset.go);
    $(".manage-body").scrollTop = 0;
  });
}

/* ---------- 책 펼침 장면 ---------- */

// 장면 자체는 CSS가 진행한다. 여기서는 건너뛰기와 정리만 한다.
const intro = $("#book-intro");

function closeIntro() {
  intro.remove();
  document.removeEventListener("keydown", closeIntro);
}

intro.addEventListener("click", closeIntro);
intro.addEventListener("animationend", (event) => {
  if (event.animationName === "intro-leave") closeIntro();
});
document.addEventListener("keydown", closeIntro);

/* ---------- 시작 ---------- */

async function refresh() {
  await Promise.all([loadTasks(), loadTaskOptions(), loadLogs(), loadDay(), loadReviews()]);
}

const TABS = ["plan", "do", "see"];
const TAB_LABEL = { plan: "Plan 계획", do: "Do 실행", see: "See 회고" };
const MANAGE_TITLE = { plan: "계획 관리", do: "실행 관리", see: "회고 관리" };
let currentTab = "plan";

function showTab(name) {
  if (!TABS.includes(name)) name = "plan";
  PageTurn.finish();
  currentTab = name;
  const index = TABS.indexOf(name);
  // 지금 장보다 앞의 장들은 넘겨져 왼쪽에 쌓여 있다.
  PageTurn.setLeaves("tab", TABS.slice(0, index).map((tab) => TAB_LABEL[tab]));
  $("#page-number").textContent = `— ${index + 1} / ${TABS.length} —`;
  for (const section of document.querySelectorAll("main > section")) {
    section.hidden = section.id !== `tab-${name}`;
  }
  for (const tab of document.querySelectorAll("nav button")) {
    if (tab.dataset.tab === name) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  $("#manage-title").textContent = MANAGE_TITLE[name];
  $("#manage-open").title = `${MANAGE_TITLE[name]} 열기`;
  $("#manage-open").setAttribute("aria-label", `${MANAGE_TITLE[name]} 창 열기`);
  for (const tab of document.querySelectorAll(".manage-tabs button")) {
    tab.setAttribute("aria-pressed", String(tab.dataset.go === name));
  }
  history.replaceState(null, "", `#${name}`); // 새로고침해도 같은 화면을 유지
  updateEdges();
}

// 넘어가는 장이 잘 보이도록, 탭이 화면 밖에 있으면 위로 맞춘다.
function scrollToTabs() {
  const view = $(".page-scroll").getBoundingClientRect();
  const nav = $("nav").getBoundingClientRect();
  if (nav.top < Math.max(view.top, 0) || nav.bottom > Math.min(view.bottom, window.innerHeight)) {
    $("nav").scrollIntoView({ block: "start" });
  }
}

// 넘길 한 장(step): 방향, 넘기기 전 준비, 화면 바꾸기, 되돌리기.
// 뒤쪽 탭이면 다음 장, 앞쪽 탭이면 이전 장이다.
function tabStep(name) {
  if (name === currentTab || !TABS.includes(name)) return null;
  const from = currentTab;
  const scroller = $(".page-scroll");
  let scrollTop = 0;
  let windowY = 0;
  return {
    direction: TABS.indexOf(name) > TABS.indexOf(from) ? "next" : "prev",
    prepare() {
      scrollTop = scroller.scrollTop;
      windowY = window.scrollY;
      scrollToTabs();
    },
    apply: () => showTab(name),
    revert() {
      showTab(from);
      scroller.scrollTop = scrollTop;
      window.scrollTo(window.scrollX, windowY);
    },
  };
}

function monthStep(delta) {
  const from = shownMonth;
  const to = new Date(from.getFullYear(), from.getMonth() + delta, 1);
  const show = (month) => {
    shownMonth = month;
    renderCalendar();
  };
  return {
    direction: delta > 0 ? "next" : "prev",
    prepare() {},
    apply: () => show(to),
    revert: () => show(from),
  };
}

// 지금 화면에서 달력의 날짜 칸이 절반 넘게 보이는가
function calendarInView() {
  if (!$("#calendar").open) return false;
  const grid = $("#cal-grid").getBoundingClientRect();
  const view = $(".page-scroll").getBoundingClientRect();
  const top = Math.max(view.top, 0);
  const bottom = Math.min(view.bottom, window.innerHeight);
  const shown = Math.min(grid.bottom, bottom) - Math.max(grid.top, top);
  return shown > Math.max(0, Math.min(grid.height, bottom - top)) / 2;
}

// 책 가장자리에서 넘길 장. 달력이 보이면 이전·다음 달, 아니면 이전·다음 장(탭)이다.
function neighborStep(side) {
  const delta = side === "next" ? 1 : -1;
  if (calendarInView()) return monthStep(delta);
  return tabStep(TABS[TABS.indexOf(currentTab) + delta]);
}

// 넘길 것이 있는 가장자리만 보이고, 무엇이 넘어가는지 이름표를 맞춘다.
function updateEdges() {
  const month = calendarInView();
  for (const [side, word, delta] of [["prev", "이전", -1], ["next", "다음", 1]]) {
    const edge = $(`.edge-${side}`);
    const unit = month ? "달" : "장";
    edge.hidden = !month && !TABS[TABS.indexOf(currentTab) + delta];
    edge.title = `누르거나 끌어서 ${word} ${unit}`;
    edge.setAttribute("aria-label", `${word} ${unit} 넘기기`);
  }
}

window.addEventListener("scroll", updateEdges, { passive: true });
$(".page-scroll").addEventListener("scroll", updateEdges, { passive: true });
$("#calendar").addEventListener("toggle", updateEdges);
const edgeWatcher = new ResizeObserver(updateEdges); // 화면 크기나 달력 높이가 바뀔 때
for (const target of [$(".page"), $("#cal-grid")]) edgeWatcher.observe(target);

// gripY: 장을 잡은 화면 높이. 탭 버튼이나 키보드로 넘길 때는 없다.
function beginStep(step, gripY) {
  step.prepare();
  return PageTurn.begin(step.direction, step.apply, step.revert, gripY);
}

function turnToTab(name) {
  PageTurn.finish(); // 넘기던 장을 먼저 마무리해야 지금 어느 장인지 정확하다.
  const step = tabStep(name);
  if (step) beginStep(step).release(true);
}

for (const tab of document.querySelectorAll("nav button")) {
  tab.addEventListener("click", () => turnToTab(tab.dataset.tab));
}

/* ---------- 책 가장자리를 눌러서·끌어서 넘기기 ---------- */

const DRAG_START_PX = 6; // 이보다 적게 움직이면 끌기가 아니라 누르기
const COMMIT_AT = 0.4; // 이만큼 넘긴 뒤 놓으면 끝까지 넘어간다
const FLICK_SPEED = 0.45; // 이보다 빠르게 튕기면(px/ms) 조금만 끌어도 넘어간다

function holdEdge(side, down) {
  PageTurn.finish();
  const step = neighborStep(side);
  if (!step) return;
  const toward = side === "next" ? -1 : 1; // 넘기는 방향: 다음 장은 왼쪽, 이전 장은 오른쪽
  let page = null; // 끌기 시작하면 생기는 장 조종기
  let progress = 0;
  let distance = 0;
  let speed = 0;
  let movedAt = down.timeStamp;

  const move = (event) => {
    if (event.pointerId !== down.pointerId) return;
    const next = (event.clientX - down.clientX) * toward;
    if (!page) {
      if (Math.abs(event.clientX - down.clientX) < DRAG_START_PX) return;
      page = beginStep(step, down.clientY);
      document.body.classList.add("is-dragging");
    }
    speed = (next - distance) / Math.max(1, event.timeStamp - movedAt);
    distance = next;
    movedAt = event.timeStamp;
    // 종이 끝이 손가락을 따라오도록: 끝의 가로 위치는 각도의 코사인에 비례한다.
    // 끌기로 인정하기까지 움직인 거리는 빼서, 첫 장면에서 종이가 튀지 않게 한다.
    const pulled = Math.max(0, distance - DRAG_START_PX);
    progress = Math.acos(Math.max(-1, 1 - pulled / page.width)) / Math.PI;
    page.drag(progress, event.clientY - down.clientY);
  };

  const end = (event) => {
    if (event.pointerId !== undefined && event.pointerId !== down.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", end);
    document.body.classList.remove("is-dragging");
    const cancelled = event.type !== "pointerup";
    if (!page) {
      if (!cancelled) beginStep(step, down.clientY).release(true); // 누르기: 누른 높이를 잡고 끝까지 넘긴다
      return;
    }
    if (event.timeStamp - movedAt > 100) speed = 0; // 멈춰 있다가 놓으면 튕긴 것이 아니다
    const flicked = speed > FLICK_SPEED && distance > 30;
    const farEnough = progress > COMMIT_AT && speed > -0.3; // 되돌리는 중이 아니어야 한다
    page.release(!cancelled && (flicked || farEnough));
  };

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", end);
}

for (const side of ["prev", "next"]) {
  const edge = $(`.edge-${side}`);
  edge.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault(); // 끄는 동안 글자가 선택되지 않게
    holdEdge(side, event);
  });
  // 키보드(Enter·Space)로 누른 경우. 마우스·터치는 위에서 처리한다.
  edge.addEventListener("click", (event) => {
    if (event.detail !== 0) return;
    PageTurn.finish();
    const step = neighborStep(side);
    if (step) beginStep(step).release(true);
  });
}

bindForm(taskForm, "tasks", taskValues);
bindForm(logForm, "logs", logValues);
bindForm(reviewForm, "reviews", reviewValues);

let searchTimer;
filterForm.addEventListener("submit", (event) => event.preventDefault());
filterForm.addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => run(loadTasks), event.target.name === "q" ? 250 : 0);
});
// reset 이벤트는 값이 초기화되기 전에 발생하므로 다음 틱에 조회한다.
filterForm.addEventListener("reset", () => setTimeout(() => {
  filterForm.elements.sort.value = "due_asc";
  run(loadTasks);
}));

seeDate.addEventListener("change", () => {
  if (!reviewForm.dataset.editId) reviewForm.elements.review_date.value = seeDate.value;
  if (seeDate.value) {
    selectedDate = seeDate.value;
    showMonthOf(selectedDate);
    renderCalendar();
  }
  run(loadDay);
});

$("#next-to-task").addEventListener("click", () => {
  const nextAction = reviewForm.elements.next_action.value.trim();
  if (!nextAction) {
    showMessage("'다음 행동'을 먼저 입력하세요.", true);
    return;
  }
  endEdit(taskForm);
  taskForm.elements.title.value = nextAction.split("\n")[0].slice(0, 200);
  taskForm.elements.notes.value = nextAction;
  showTab("plan");
  showMessage("내용을 확인한 뒤 '저장'을 누르면 새 계획이 됩니다. 작성 중인 회고는 따로 저장하세요.");
});

$("#today-line").textContent = new Date().toLocaleDateString("ko-KR",
  { year: "numeric", month: "long", day: "numeric", weekday: "long" });
seeDate.value = today();
reviewForm.elements.review_date.value = today();
logForm.elements.log_date.value = today();
showTab(location.hash.slice(1));
renderCalendar();
run(refresh);
