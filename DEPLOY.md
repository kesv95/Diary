# 웹 배포 (GitHub Pages + Python API)

GitHub Pages는 화면 파일만 제공하므로, 이 앱의 `/api/...` 요청은 별도의 Python 서버로 보내야 합니다. 데이터베이스도 서버 재시작 뒤에 유지되는 PostgreSQL을 연결해야 합니다.

## API 서버 환경변수

`render.yaml`을 이용해 Render에서 Blueprint를 생성하고 저장소 `kesv95/Diary`의 `main` 브랜치에 연결합니다. Render의 무료 웹 서비스는 비활성 상태가 이어지면 잠들 수 있어 첫 요청이 늦게 응답할 수 있습니다.

- Build command: `pip install -r requirements.txt`
- Start command: `python server.py`
- `HOST`: `0.0.0.0`
- `DATABASE_URL`: 영구 보존되는 PostgreSQL의 연결 URL
- `CORS_ORIGINS`: `https://kesv95.github.io`
- `DIARY_API_TOKEN`: 아래 명령으로 만든 비밀 토큰

```powershell
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

`DATABASE_URL`에는 Neon PostgreSQL 연결 주소를 넣고, `DIARY_API_TOKEN`에는 위 명령으로 만든 값을 넣습니다. 두 값은 Render의 비밀 환경변수로만 설정합니다. 저장소 파일이나 `static/config.js`에 넣지 마세요. Neon 무료 플랜은 시간 제한 없이 제공되지만 사용량 한도가 있으므로, 사용량과 데이터 백업을 확인하세요. Render 무료 PostgreSQL은 30일 후 만료되고 무료 웹 서비스의 로컬 파일 시스템은 영구 저장소가 아니므로 이 구성에서는 Neon을 DB로 사용합니다.

## 프론트엔드 연결

Render에서 서비스가 생성되면 서비스의 HTTPS 주소를 `static/config.js`에 입력합니다.

```js
window.DIARY_API_BASE = "https://your-api.example.com";
```

이 변경을 `main`에 푸시하면 GitHub Pages가 새 화면을 배포합니다. 페이지를 다시 열면 API 토큰을 묻습니다. 토큰은 현재 브라우저 탭의 세션에만 저장됩니다.

## 접근 제어

API는 `DIARY_API_TOKEN` 없이는 외부 API 요청을 허용하지 않습니다. 브라우저에서 토큰을 입력해야 기록을 조회하거나 바꿀 수 있습니다. 토큰은 비공개로 보관하고, 노출되면 호스팅 환경변수에서 교체하세요.
