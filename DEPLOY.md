# Supabase 연결

GitHub Pages 화면에서 Supabase Auth와 PostgreSQL Data API를 직접 사용합니다. 별도 Render API 서버는 필요하지 않습니다.

## 1. Supabase 프로젝트 만들기

1. Supabase에서 프로젝트를 생성합니다.
2. SQL Editor에서 `supabase/schema.sql` 전체를 실행합니다. 이 스키마는 `tasks`, `do_logs`, `reviews` 테이블과 사용자별 RLS 정책을 설정합니다.
3. Authentication의 Users에서 이메일과 비밀번호로 사용할 계정을 만듭니다. 이 일기는 로그인한 계정의 데이터만 읽고 쓸 수 있습니다.
4. Project Settings의 API Keys에서 Project URL과 publishable key(구형 프로젝트는 anon key)를 확인합니다.

## 2. GitHub Pages 설정

`static/config.js`에 Project URL과 publishable/anon key를 넣습니다.

```js
window.DIARY_SUPABASE_URL = "https://YOUR-PROJECT.supabase.co";
window.DIARY_SUPABASE_ANON_KEY = "YOUR-PUBLISHABLE-OR-ANON-KEY";
```

publishable/anon key는 브라우저에 공개되는 키입니다. **secret 또는 service_role 키는 절대 여기에 넣지 마세요.** 테이블별 RLS 정책이 로그인 사용자 소유 데이터만 허용합니다.

변경 사항을 `main`에 푸시하면 GitHub Pages가 배포합니다. 페이지를 새로 열면 Supabase 계정 이메일과 비밀번호를 물으며, 인증 세션은 현재 브라우저 탭의 세션 저장소에 유지됩니다.

## 데이터 범위

기존 로컬 SQLite 파일은 자동으로 Supabase로 옮겨지지 않습니다. 처음 연결하면 Supabase의 새 데이터베이스를 사용합니다. 개인 기록이 포함된 기존 `data/diary.db`는 저장소에 올라가지 않았습니다.
