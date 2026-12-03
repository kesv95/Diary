# Supabase 연결 (로그인 없음)

GitHub Pages는 `server.py`를 실행할 수 없으므로, 화면이 Supabase PostgreSQL의 Data API를 직접 사용합니다.

> **공개되어도 괜찮은 내용만 입력하세요.** 사이트 주소를 아는 사람은 누구나 모든 기록을 보고, 고치고, 지울 수 있습니다.

## 1. 테이블 만들기

1. Supabase에서 프로젝트를 만듭니다.
2. SQL Editor에서 `supabase/schema.sql` 전체를 실행합니다. 예전 로그인 버전을 이미 실행했어도 그대로 실행하면 됩니다.

## 2. 설정 넣기

Project URL과 publishable key(구형 프로젝트는 anon key)를 `static/config.js`에 넣습니다.

```js
window.DIARY_SUPABASE_URL = "https://YOUR-PROJECT.supabase.co";
window.DIARY_SUPABASE_ANON_KEY = "YOUR-PUBLISHABLE-OR-ANON-KEY";
```

publishable/anon key는 브라우저에 공개되는 키입니다. **secret 또는 service_role 키는 절대 넣지 마세요.**

## 3. 배포와 확인

`main`에 푸시하면 GitHub Pages가 배포합니다. 로그인 창 없이 바로 열립니다.
계획을 작성 → 새로고침 → 수정 → 삭제해 보며 저장되는지 확인합니다.

## 데이터 범위

기존 로컬 SQLite(`data/diary.db`) 기록은 자동으로 옮겨지지 않습니다.
