"use strict";

/* 책장 넘김과 종이 더미. 외부 라이브러리 없이 CSS 2D Transform과 clip-path로 넘긴다.
   - 왼쪽과 오른쪽에 낱장 요소를 조금씩 어긋나게 겹쳐 종이 두께를 만든다.
     장을 넘길수록 왼쪽 더미는 두꺼워지고 오른쪽 더미는 얇아진다.
   - 넘어가는 장은 손이 잡은 점을 따라 비스듬한 원통처럼 말린다. 잡은 점과 지금 위치로
     '말리기 시작하는 선'을 정하고, 장을 이 선에 나란한 띠로 잘라 띠마다 눌러서 둥글게 보이게 한다.
     선 너머로 다 말려 넘어간 부분은 뒷면이 보이는 평평한 종이가 된다.
   - 책등에 묶인 선은 어떤 경우에도 말리지 않는다.
   - 입력칸과 저장 기능을 건드리지 않도록 넘어가는 장은 화면의 사본이다. */
const PageTurn = (() => {
  const SLICES = 7; // 말린 부분의 앞면·뒷면을 각각 나누는 띠 수. 많을수록 둥글지만 느린 기기에서는 무겁다.
  const DURATION = 1500; // 한 장이 넘어가는 시간(ms). 말림이 펴지는 시간이 조금 더 붙는다.
  const CURL_RADIUS = 0.15; // 말리는 원통의 굵기(장 너비에 대한 비율). 클수록 크게 둥글게 말린다.
  const TILT = 0.24; // 위·아래를 잡았을 때 접는 선이 기우는 정도
  const FLEX = 2.5; // 빨리 넘길 때 더 크게 말리는 정도
  const TIP_LAG_MS = 140; // 말림이 손의 속도를 뒤따라오는 지연. 클수록 낭창거린다.
  const BASE_SHEETS = 6; // 실제 책처럼 양쪽에 항상 있는 낱장 수 (표지 쪽 속지)
  const SHEETS_PER_TURN = 4; // 한 장을 넘길 때마다 오른쪽에서 왼쪽으로 옮겨 가는 낱장 수
  const MAX_TURNS = 3; // 두께에 반영하는 최대 넘김 수
  const FOLLOW_MS = 85; // 끄는 장이 손가락을 따라오는 지연. 클수록 묵직하고 부드럽다.
  const active = new Map();

  const book = document.querySelector(".journal");
  const page = book.querySelector(".page");
  const turned = book.querySelector(".turned");
  const remaining = book.querySelector(".remaining");
  const pile = []; // 왼쪽에 쌓인 장. 마지막 항목이 맨 위다. { kind, label }

  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function div(className, text) {
    const element = document.createElement("div");
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  /* ---------- 왼쪽 면 ---------- */

  // 쌓인 상태 entries일 때 왼쪽 면의 모습. 너비는 항상 오른쪽 면과 같다.
  // (좁은 화면에서는 .turned 폭만큼만 오른쪽 끝이 보인다.)
  function turnedSheet(entries) {
    const top = entries[entries.length - 1];
    const sheet = div(top ? "turned-sheet has-leaf" : "turned-sheet");
    sheet.style.width = `${page.offsetWidth}px`;
    const note = div("turned-note");
    const title = document.createElement("strong");
    const detail = document.createElement("span");
    title.textContent = top ? top.label : "Plan · Do · See";
    detail.textContent = top ? `넘긴 장 ${entries.length}` : "오늘도\n계획하고, 실행하고, 돌아보기";
    note.append(title, detail);
    // 아래로 스크롤해도 글이 화면에 보이는 높이에 놓는다.
    const scrolled = -turned.getBoundingClientRect().top;
    note.style.top = `${Math.max(90, Math.min(scrolled + 90, turned.offsetHeight - 200))}px`;
    sheet.append(note);
    return sheet;
  }

  /* ---------- 종이 더미 ---------- */

  // count장을 넘겼을 때의 낱장 수. 좌우의 합은 항상 같고, 넘긴 만큼 왼쪽으로 옮겨 간다.
  const leftSheets = (count) => BASE_SHEETS + Math.min(count, MAX_TURNS) * SHEETS_PER_TURN;
  const rightSheets = (count) =>
    BASE_SHEETS + (MAX_TURNS - Math.min(count, MAX_TURNS)) * SHEETS_PER_TURN;

  // 낱장들. 깊은 것부터 넣어, 위에 있는 장이 나중에 그려지게 한다.
  // --depth만큼 바깥·아래로 어긋나는 위치는 style.css가 계산한다.
  function sheets(count) {
    return Array.from({ length: count }, (_, index) => {
      const sheet = div("stack-sheet");
      sheet.style.setProperty("--depth", count - index);
      return sheet;
    });
  }

  function paintTurned(entries) {
    const clip = div("turned-clip");
    clip.append(turnedSheet(entries));
    // 맨 위 면(clip) 아래에 기본 두께와 이미 넘긴 낱장들이 깔린다.
    turned.replaceChildren(...sheets(leftSheets(entries.length)), clip);
  }

  // count장을 넘겼을 때 오른쪽에 남아 있는 낱장들
  function paintRemaining(count) {
    remaining.replaceChildren(...sheets(rightSheets(count)));
  }

  function paintStacks() {
    paintTurned(pile);
    paintRemaining(pile.length);
  }

  /** kind 종류의 쌓인 장을 labels와 똑같이 맞춘다. 남는 장은 빼고, 새 장은 맨 위에 올린다. */
  function setLeaves(kind, labels) {
    for (let index = pile.length - 1; index >= 0; index -= 1) {
      if (pile[index].kind === kind && !labels.includes(pile[index].label)) pile.splice(index, 1);
    }
    for (const label of labels) {
      if (!pile.some((entry) => entry.kind === kind && entry.label === label)) {
        pile.push({ kind, label });
      }
    }
    // 넘기는 중에는 왼쪽 면을 바꾸지 않는다. 끝나면 done()이 다시 그린다.
    if (!active.has(page)) paintStacks();
  }

  /* ---------- 넘어가는 종이 ---------- */

  // 오른쪽 면의 현재 모습을 복사한다. 속지와 같은 클래스를 써서 여백·무늬·그늘이 똑같이 보인다.
  // 입력 중인 값은 속성으로 옮겨야 사본에도 보인다.
  // 사본은 항상 원본보다 뒤에 놓이므로 id로 찾으면 원본이 먼저 선택된다.
  function snapshot() {
    const copy = div("page turn-content");
    // 책갈피 끈은 장과 함께 넘어가지 않으므로 복사하지 않는다.
    copy.append(...Array.from(page.children)
      .filter((child) => !child.matches(".ribbon"))
      .map((child) => child.cloneNode(true)));
    const fields = "input, textarea, select";
    const sources = page.querySelectorAll(fields);
    copy.querySelectorAll(fields).forEach((field, index) => {
      const value = sources[index].value;
      if (field.tagName === "TEXTAREA") field.textContent = value;
      else if (field.tagName === "SELECT") {
        for (const option of field.options) option.toggleAttribute("selected", option.value === value);
      } else field.setAttribute("value", value);
    });
    copy.querySelectorAll("[hidden]").forEach((node) => node.remove());
    // 속지 안에서 스크롤한 위치도 사본에 똑같이 반영한다.
    copy.querySelector(".page-body").style.marginTop = `${-page.querySelector(".page-scroll").scrollTop}px`;
    return copy;
  }

  // content의 가로 위치 offset부터 보여 주는 종이 한 면
  function paperFace(className, content, offset = 0) {
    const face = div(`turn-face ${className}`);
    face.style.backgroundPosition = `${-offset}px 0`;
    const copy = content.cloneNode(true);
    copy.style.left = `${-offset}px`;
    face.append(copy);
    return face;
  }

  /* ---------- 말리는 종이의 모양 ----------
     좌표는 장 하나를 기준으로 한다. x = 책등(0)에서 바깥 끝(width), y = 위(0)에서 아래(height).
     n은 접는 선에서 말려 올라가는 쪽을 향한 방향, d는 접는 선에서 n 쪽으로 간 거리다. */

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  // 다각형에서 sign * (d - limit) >= 0 인 부분만 남긴다.
  function clip(points, distanceOf, limit, sign) {
    const kept = [];
    points.forEach((from, index) => {
      const to = points[(index + 1) % points.length];
      const a = sign * (distanceOf(from) - limit);
      const b = sign * (distanceOf(to) - limit);
      if (a >= 0) kept.push(from);
      if ((a >= 0) !== (b >= 0)) {
        const t = a / (a - b);
        kept.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
      }
    });
    return kept;
  }

  const polygon = (points) =>
    `polygon(${points.map(([x, y]) => `${x.toFixed(2)}px ${y.toFixed(2)}px`).join(",")})`;

  /** 잡은 점 (width, gripY)가 point에 가 있을 때의 접는 선과 원통 굵기.
      radius는 원하는 굵기이며, 책등이 말리게 되면 줄인다. */
  function foldOf(width, height, gripY, point, radius) {
    const spineEnds = [[0, 0], [0, height]];
    let [x, y] = point;
    // 종이는 늘어나지 않으므로, 잡은 점은 책등의 위·아래 끝에서 원래보다 멀어질 수 없다.
    for (let round = 0; round < 24; round += 1) {
      for (const [sx, sy] of spineEnds) {
        const reach = Math.hypot(width - sx, gripY - sy);
        const length = Math.hypot(x - sx, y - sy);
        if (length > reach) {
          x = sx + ((x - sx) * reach) / length;
          y = sy + ((y - sy) * reach) / length;
        }
      }
    }
    const length = Math.hypot(width - x, gripY - y);
    if (length < 0.5) return null; // 아직 들리지 않았다.
    const n = [(width - x) / length, (gripY - y) / length];
    // 책등의 두 끝이 접는 선 안쪽(d <= 0)에 남는 가장 큰 굵기
    const room = Math.min(...spineEnds.map(([sx, sy]) => (width - sx) * n[0] + (gripY - sy) * n[1]));
    const r = Math.max(0, Math.min(radius, (length / Math.PI) * 0.9, (2 * room - length) / Math.PI));
    const depth = (length + Math.PI * r) / 2; // 잡은 점에서 접는 선까지의 거리
    const distanceOf = ([px, py]) => (px - width) * n[0] + (py - gripY) * n[1] + depth;
    return { n, r, depth, distanceOf };
  }

  // 접는 선에서 d만큼 떨어진 곳이 말린 뒤에 놓이는 거리
  function rolled(d, r) {
    if (d <= 0) return d;
    if (d < Math.PI * r) return r * Math.sin(d / r);
    return Math.PI * r - d;
  }

  // 거리 d를 base + scale * d 로 바꾸는 CSS matrix와, 점에 같은 변환을 적용하는 함수
  function squash({ n, distanceOf }, scale, base) {
    const k = scale - 1;
    const atOrigin = distanceOf([0, 0]);
    const shift = base + k * atOrigin;
    const values = [1 + k * n[0] * n[0], k * n[0] * n[1], k * n[0] * n[1], 1 + k * n[1] * n[1],
      shift * n[0], shift * n[1]];
    return {
      css: `matrix(${values.map((value) => value.toFixed(6)).join(",")})`,
      apply: ([x, y]) => [values[0] * x + values[2] * y + values[4], values[1] * x + values[3] * y + values[5]],
    };
  }

  // 접는 선에 나란한 그늘 무늬. stops: [d, 색]. 모든 띠가 같은 무늬를 써서 이음새가 보이지 않는다.
  function bandGradient({ n, distanceOf }, width, height, stops) {
    const angle = Math.atan2(n[0], -n[1]);
    const length = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle));
    const start = distanceOf([width / 2, height / 2]) - length / 2; // 무늬가 시작하는 곳의 d
    return `linear-gradient(${((angle * 180) / Math.PI).toFixed(3)}deg,${
      stops.map(([d, color]) => `${color} ${(d - start).toFixed(2)}px`).join(",")})`;
  }

  const dark = (alpha) => `rgba(66,38,10,${alpha.toFixed(3)})`;
  const light = (alpha) => `rgba(255,247,220,${alpha.toFixed(3)})`;

  /* ---------- 넘어가는 장의 요소 ---------- */

  // 앞면·뒷면의 사본을 띠마다 하나씩 만든다. mirrored면 내용을 좌우로 뒤집어 둔다.
  function buildPiece(className, content, mirrored) {
    const piece = div(`curl-piece ${className}`);
    const face = paperFace("curl-face", content);
    if (mirrored) face.classList.add("mirrored");
    const shade = div("curl-shade");
    piece.append(face, shade);
    return { piece, shade };
  }

  // front: 들리기 전에 보이는 면, rear: 넘어간 뒤에 보이는 면. forward가 아니면 왼쪽 장을 좌우로 뒤집어 쓴다.
  function buildLeaf(front, rear, width, forward) {
    const leaf = div("curl");
    leaf.style.width = `${width}px`;
    if (!forward) leaf.classList.add("backward");
    const cast = div("curl-cast"); // 아래 면에 지는 그림자
    const drop = div("curl-drop"); // 넘어간 부분이 앞쪽 종이에 드리우는 그림자
    const dropShape = div("curl-drop-shape");
    drop.append(dropShape);
    // 뒤에 넣을수록 위에 그려진다. 원통을 따라 높아지는 순서다.
    const flat = buildPiece("front", front, !forward);
    const frontSlices = Array.from({ length: SLICES }, () => buildPiece("front", front, !forward));
    const rearSlices = Array.from({ length: SLICES }, () => buildPiece("rear", rear, forward));
    const flap = buildPiece("rear", rear, forward);
    leaf.append(cast, flat.piece, drop,
      ...[...frontSlices, ...rearSlices, flap].map((part) => part.piece));
    return { leaf, cast, drop, dropShape, flat, frontSlices, rearSlices, flap };
  }

  // 띠 하나를 그린다. 보일 부분이 없으면 숨긴다.
  function place({ piece, shade }, points, matrix, gradient) {
    piece.hidden = points.length < 3;
    if (piece.hidden) return;
    piece.style.clipPath = polygon(points);
    piece.style.transform = matrix;
    shade.style.backgroundImage = gradient;
  }

  /* progress 0 = 들리기 전, 1 = 반대쪽에 내려앉은 상태 (왼쪽 장을 넘길 때는 좌우를 뒤집은 좌표다).
     grip: { y: 잡은 높이, lift: 손이 위아래로 움직인 거리 }
     trail: 말림이 손보다 뒤처진 정도. 빠르게 움직일수록 크다. */
  function pose(sheet, width, height, progress, trail, grip) {
    const arc = Math.max(0, Math.sin(Math.PI * progress));
    const travel = width * (1 - Math.cos(Math.PI * progress)); // 잡은 점이 가로로 간 거리
    // 아래를 잡으면 모서리가 위로, 위를 잡으면 아래로 끌려가며 접는 선이 기운다.
    const tilt = clamp((grip.y / height - 0.5) * 2, -1, 1);
    let rise = -tilt * TILT * width * arc * arc;
    // 손의 위아래 움직임은 장이 어느 정도 들린 뒤부터 따라가고, 내려앉기 전에 사라진다.
    const settle = clamp((progress - 0.55) / 0.45, 0, 1);
    rise += grip.lift * Math.min(1, travel / (width * 0.4)) * (1 - settle * settle * (3 - 2 * settle));
    rise = clamp(rise, -travel * 0.85, travel * 0.85);
    const radius = width * CURL_RADIUS * Math.sqrt(arc) * (1 + clamp(trail * FLEX, -0.35, 0.6));
    const fold = foldOf(width, height, grip.y, [width - travel, grip.y + rise], radius);

    const page = [[0, 0], [width, 0], [width, height], [0, height]];
    const pieces = [...sheet.frontSlices, ...sheet.rearSlices, sheet.flap];
    if (!fold) {
      place(sheet.flat, page, "none", "none");
      for (const part of pieces) place(part, [], "none", "none");
      sheet.cast.style.opacity = "0";
      sheet.drop.style.opacity = "0";
      return null;
    }

    const { r, distanceOf, n } = fold;
    const round = Math.PI * r; // 원통에 감긴 길이
    const frontShade = bandGradient(fold, width, height, [
      [-width * 0.22, dark(0)], [-r * 0.6, light(0.2 * arc)], [r * 0.25, light(0.12 * arc)],
      [r * 0.9, dark(0.14 * arc)], [r * 1.6, dark(0.42 * arc)],
    ]);
    const rearShade = bandGradient(fold, width, height, [
      [r * 1.57, dark(0.4 * arc)], [r * 2.1, dark(0.1 * arc)], [r * 2.55, light(0.38 * arc)],
      [round, dark(0.04 * arc)], [round + 26, dark(0.1 * arc)], [round + width * 0.4, light(0.1 * arc)],
      [round + width, dark(0.08 * arc)],
    ]);

    // 아직 말리지 않은 부분
    place(sheet.flat, clip(page, distanceOf, 0, -1), "none", frontShade);

    // 원통에 감긴 부분: 앞쪽 절반(앞면)과 뒤쪽 절반(뒷면)
    const half = round / 2;
    const slice = (part, from, to, gradient) => {
      if (r < 0.5) {
        place(part, [], "none", "none");
        return;
      }
      const scale = (rolled(to, r) - rolled(from, r)) / (to - from);
      // 이웃 띠와의 틈이 비치지 않게 조금씩 겹친다.
      const points = clip(clip(page, distanceOf, from - 0.3, 1), distanceOf, to + 1.2, -1);
      place(part, points, squash(fold, scale, rolled(from, r) - scale * from).css, gradient);
    };
    sheet.frontSlices.forEach((part, index) => {
      slice(part, (half * index) / SLICES, (half * (index + 1)) / SLICES, frontShade);
    });
    sheet.rearSlices.forEach((part, index) => {
      slice(part, half + (half * index) / SLICES, half + (half * (index + 1)) / SLICES, rearShade);
    });

    // 넘어가 뒤집힌 부분
    const turnedOver = squash(fold, -1, round);
    const flapPoints = clip(page, distanceOf, round, 1);
    place(sheet.flap, flapPoints, turnedOver.css, rearShade);

    sheet.drop.style.opacity = arc.toFixed(3);
    sheet.dropShape.style.clipPath = flapPoints.length < 3 ? "polygon(0 0,0 0,0 0)"
      : polygon(flapPoints.map(turnedOver.apply).map(([x, y]) => [x + n[0] * 12, y + 6]));

    // 말린 원통 바로 바깥의 아래 면에 지는 그림자
    sheet.cast.style.opacity = Math.min(1, arc * 1.5).toFixed(3);
    sheet.cast.style.clipPath = polygon(clip(page, distanceOf, 0, 1));
    sheet.cast.style.backgroundImage = bandGradient(fold, width, height, [
      [0, dark(0.34)], [r * 0.95, dark(0.42)], [r + 22, dark(0.14)], [r + 64, dark(0)],
    ]);
    return fold;
  }

  function finish() {
    active.get(page)?.();
  }

  // 지금 위치와 속도에서 이어서 goal에 속도 0으로 내려앉는 곡선(3차 Hermite).
  // 손을 놓는 순간 속도가 갑자기 바뀌지 않는다. 가만히 있다가 시작하면 천천히 출발한다.
  function glide(from, goal, velocity) {
    const distance = goal - from;
    const duration = DURATION * Math.max(0.45, Math.sqrt(Math.abs(distance)));
    let slope = velocity * duration;
    // 반대 방향 속도는 버리고, 너무 빠르면 목표를 지나치지 않는 크기로 줄인다.
    if (slope * distance <= 0) slope = 0;
    else if (Math.abs(slope) > 3 * Math.abs(distance)) slope = 3 * distance;
    const at = (u) => from + slope * u * (1 - u) ** 2 + distance * u * u * (3 - 2 * u);
    return { duration, at };
  }

  // 지연(ms)을 두고 목표를 따라갈 때, elapsed 동안 좁히는 비율. 프레임 간격이 달라도 같은 속도다.
  const catchUp = (elapsed, delay) => 1 - Math.exp(-elapsed / delay);

  /**
   * 책장 넘김을 시작한다. apply()로 화면을 먼저 바꾸고, 돌려준 조종기로 장을 움직인다.
   *   drag(t, lift)    손가락을 따라 장을 놓는다. t: 0(시작) ~ 1(다 넘어감), lift: 위아래로 움직인 거리(px)
   *   release(commit)  true면 끝까지 넘기고, false면 제자리로 되돌린 뒤 revert()로 화면도 되돌린다.
   * direction: "next" 또는 "prev"
   * gripY: 장을 잡은 화면 높이(clientY). 없으면 아래 모서리 근처를 잡은 것으로 한다.
   */
  function begin(direction, apply, revert, gripY) {
    finish(); // 넘기는 중에 또 시작하면 앞의 장은 바로 마무리한다.
    const width = page.offsetWidth;
    if (reducedMotion() || !width) {
      // 움직임 없이: 넘기기로 확정할 때만 화면을 바꾼다.
      return { width: width || 1, drag() {}, release(commit) { if (commit) apply(); } };
    }

    const oldContent = snapshot();
    const oldPile = pile.slice();
    // 넘기는 동안 책이 먼저 줄어들면 종이가 책 밖으로 나가므로 이전 높이를 유지한다.
    page.style.minHeight = `${page.offsetHeight}px`;
    apply(); // 오른쪽 면과 쌓인 장(setLeaves)이 새 상태가 된다.
    const newContent = snapshot();
    const newPile = pile.slice();

    // 종이는 속지 가운데 지금 화면에 보이는 부분과 같은 크기로 만든다.
    const bookRect = book.getBoundingClientRect();
    const rect = page.getBoundingClientRect();
    const leftRect = turned.getBoundingClientRect();
    const top = Math.max(0, -rect.top);
    const bottom = Math.min(rect.height, window.innerHeight - rect.top);
    if (bottom - top < 1) {
      page.style.minHeight = "";
      return { width, drag() {}, release(commit) { if (!commit) revert(); } };
    }
    const height = bottom - top;
    const spine = rect.left - leftRect.left;

    const forward = direction === "next";
    // 넘어가는 장의 뒷면: 다음 장이면 내려앉은 뒤의 왼쪽 모습, 이전 장이면 들리기 전의 모습
    const back = turnedSheet(forward ? newPile : oldPile);
    for (const content of [oldContent, newContent, back]) {
      content.style.width = `${rect.width}px`;
      content.style.height = `${rect.height}px`;
      content.style.top = `${-top}px`;
    }

    // 다음 장: 오른쪽 더미에서는 바로 한 장이 빠지고, 왼쪽에는 내려앉은 뒤에 쌓인다.
    // 이전 장: 왼쪽 더미에서는 바로 한 장이 빠지고, 오른쪽에는 내려앉은 뒤에 돌아온다.
    paintTurned(forward ? oldPile : newPile);
    paintRemaining(forward ? newPile.length : oldPile.length);

    const stage = div("turn");
    stage.setAttribute("aria-hidden", "true");
    stage.inert = true;
    // .journal에는 테두리가 없으므로 화면 좌표의 차이가 그대로 위치가 된다.
    stage.style.left = `${leftRect.left - bookRect.left}px`;
    stage.style.top = `${rect.top - bookRect.top + top}px`;
    stage.style.width = `${rect.right - leftRect.left}px`;
    stage.style.height = `${height}px`;

    // 이전 장은 왼쪽 장이 넘어가므로, 아직 덮이지 않은 오른쪽 면에는 이전 화면을 남겨 둔다.
    if (!forward) {
      const under = paperFace("turn-under", oldContent);
      under.style.left = `${spine}px`;
      under.style.width = `${rect.width}px`;
      stage.append(under);
    }
    // 이전 장을 그리는 방법은 화면 너비에 따라 다르다.
    // - 두 면이 펼쳐진 화면: 왼쪽 장을 좌우로 뒤집어(.curl.backward) 오른쪽으로 넘긴다.
    // - 왼쪽 면이 좁은 화면: 왼쪽 장은 화면 밖이라 보이지 않으므로, 다음 장 넘김을 거꾸로 보여 준다.
    //   이전 장이 책등 쪽에서부터 펼쳐지며 오른쪽 면을 덮는다.
    const mirrored = !forward && spine >= rect.width * 0.9;
    const rewind = !forward && !mirrored;
    let sheet;
    if (forward) sheet = buildLeaf(oldContent, back, rect.width, true);
    else if (mirrored) sheet = buildLeaf(back, newContent, rect.width, false);
    else sheet = buildLeaf(newContent, back, rect.width, true);
    sheet.leaf.style.left = `${spine}px`;
    stage.append(sheet.leaf);

    const grip = {
      y: gripY === undefined ? height * 0.9
        : clamp(gripY - (rect.top + top), height * 0.04, height * 0.96),
      lift: 0,
    };
    let liftTarget = 0;
    // 좌우를 뒤집어 그릴 때는 진행률을 뒤집지 않는다. (둘 다 뒤집으면 장이 손과 반대로 움직인다.)
    // 거꾸로 보여 줄 때만 진행률을 뒤집는다.
    const show = (progress, trail) => pose(sheet, rect.width, height,
      rewind ? 1 - progress : progress, trail, grip);
    show(0, 0);
    book.append(stage);

    let progress = 0; // 책등 쪽의 위치. 0 = 시작, 1 = 다 넘어감
    let tip = 0; // 바깥 끝의 위치. progress를 늦게 따라간다.
    let target = 0; // 끄는 동안 손가락이 가리키는 위치
    let velocity = 0; // progress의 속도(1ms당)
    let motion = null; // 손을 놓은 뒤의 움직임
    let playedMs = 0;
    let frameId = 0;
    let lastTime = null;
    let timer = 0;
    let commit = false; // 끝까지 넘기기로 했는가
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(frameId);
      clearTimeout(timer);
      stage.remove();
      page.style.minHeight = "";
      active.delete(page);
      if (!commit) revert(); // 넘기다 만 장: 화면도 원래대로
      paintStacks(); // 내려앉은 장이 더미에 쌓인다.
    };
    active.set(page, done);

    // 끌기와 놓은 뒤의 움직임을 한 흐름으로 그린다.
    const frame = (time) => {
      // 사본을 만든 직후처럼 프레임이 늦어도 장이 건너뛰지 않게 간격을 제한한다.
      const elapsed = lastTime === null ? 16 : Math.min(40, Math.max(1, time - lastTime));
      lastTime = time;
      const before = progress;
      let landed = false;
      if (motion) {
        playedMs += elapsed;
        const u = Math.min(1, playedMs / motion.duration);
        progress = motion.at(u);
        landed = u === 1;
      } else {
        progress += (target - progress) * catchUp(elapsed, FOLLOW_MS);
      }
      grip.lift += (liftTarget - grip.lift) * catchUp(elapsed, FOLLOW_MS);
      velocity += ((progress - before) / elapsed - velocity) * catchUp(elapsed, 40);
      tip += (progress - tip) * catchUp(elapsed, TIP_LAG_MS);
      const flat = Math.abs(progress - tip) < 0.004; // 바깥 끝까지 다 따라왔는가
      if (landed && flat) {
        done();
        return;
      }
      show(progress, progress - tip);
      // 손가락이 멈추고 종이도 다 따라왔으면 다음 움직임까지 쉰다.
      if (!motion && flat && Math.abs(target - progress) < 0.001
        && Math.abs(liftTarget - grip.lift) < 0.5) {
        frameId = 0;
        lastTime = null;
        velocity = 0;
        return;
      }
      frameId = requestAnimationFrame(frame);
    };
    const wake = () => {
      if (!frameId) frameId = requestAnimationFrame(frame);
    };

    return {
      width: rect.width,
      drag(value, lift = 0) {
        if (finished || motion) return;
        target = clamp(value, 0, 1);
        liftTarget = lift;
        wake();
      },
      release(shouldCommit) {
        if (finished || motion) return;
        commit = shouldCommit;
        const goal = commit ? 1 : 0;
        if (Math.abs(goal - progress) < 0.001) {
          done();
          return;
        }
        motion = glide(progress, goal, velocity);
        // 화면이 숨겨져 프레임이 멈춰도 사본이 남지 않도록 하는 안전장치
        timer = setTimeout(done, motion.duration * 2 + 800);
        wake();
      },
    };
  }

  /** update()로 화면을 바꾸면서 한 장을 끝까지 넘긴다. */
  function turn(direction, update) {
    begin(direction, update, () => {}).release(true);
  }

  // 화면 크기나 스크롤 위치가 바뀌면 왼쪽 면을 다시 맞춘다.
  let repaint = 0;
  const schedule = () => {
    cancelAnimationFrame(repaint);
    repaint = requestAnimationFrame(() => {
      if (!active.has(page)) paintStacks();
    });
  };
  window.addEventListener("scroll", schedule, { passive: true });
  new ResizeObserver(schedule).observe(page);

  return { begin, turn, finish, setLeaves };
})();
