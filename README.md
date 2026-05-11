# Claude Code 팀 사용량 대시보드

Anthropic Admin API의 **Claude Code Analytics** 데이터를 매일 자동으로 수집하고, 정적 웹 대시보드로 시각화합니다.
GitHub Actions가 매일 한 번 데이터를 가져와 저장하고, GitHub Pages가 대시보드를 호스팅합니다. 별도 서버나 DB가 필요 없습니다.

> 라이브 URL (Pages 활성화 후): https://kkmwkk.github.io/claude-usage-dashboard/

---

## 1. 프로젝트 개요

- **수집**: GitHub Actions가 매일 KST 09:00 (UTC 00:00)에 어제 날짜의 사용량을 Anthropic Admin API에서 받아옵니다.
- **저장**: `docs/data/YYYY-MM-DD.json` 파일로 커밋됩니다. `docs/data/index.json`이 모든 날짜를 인덱싱합니다.
  - GitHub Pages가 `docs/` 폴더를 루트로 서빙하기 때문에, 브라우저에서 `/data/...` 경로로 직접 fetch할 수 있도록 데이터도 `docs/` 하위에 둡니다.
- **표시**: `docs/` 폴더의 정적 HTML/JS 대시보드가 같은 폴더의 JSON을 fetch해서 Chart.js로 그립니다.
- **호스팅**: GitHub Pages가 `docs/` 폴더 그대로 정적으로 서빙합니다.

데이터, 빌드, 호스팅 모두 GitHub에서 일어나기 때문에 **유지비가 들지 않습니다**.

---

## 2. 아키텍처

```
            ┌──────────────────────────────┐
            │ GitHub Actions (cron 매일)    │
            │  .github/workflows/          │
            │  daily-collect.yml           │
            └──────────────┬───────────────┘
                           │ ANTHROPIC_ADMIN_KEY (Secret)
                           ▼
            ┌──────────────────────────────┐
            │ scripts/collect.ts            │
            │  - 어제 날짜 자동 계산        │
            │  - Admin API 페이지네이션     │
            │  - 401/429/5xx 명확한 에러    │
            └──────────────┬───────────────┘
                           │ JSON write & commit
                           ▼
       ┌─────────────────────────────────────────┐
       │ docs/  ← GitHub Pages 소스               │
       │  ├─ index.html                           │
       │  ├─ style.css   (다크 테마)              │
       │  ├─ app.js      (Chart.js로 시각화)      │
       │  └─ data/                                │
       │      ├─ 2026-05-10.json                  │
       │      ├─ 2026-05-11.json                  │
       │      └─ index.json   (날짜 인덱스)       │
       └─────────────────────────────────────────┘
```

---

## 3. 빠른 시작 가이드 (사용자가 해야 할 일)

이 저장소를 클론하거나 fork한 직후, 아래 4단계만 진행하면 됩니다.

### 3-1. Anthropic Admin Key 발급

1. https://console.anthropic.com 로 로그인합니다.
2. 좌측 메뉴 **Settings → API Keys** 로 이동합니다.
3. **Create Admin Key** 버튼을 눌러 새 키를 만듭니다.
   - 일반 API 키가 아니라 **Admin Key**여야 합니다. Usage Report API는 Admin Key로만 호출됩니다.
4. 생성된 키 값(`sk-ant-admin-...`)을 안전한 곳에 복사해둡니다. 페이지를 닫으면 다시 볼 수 없습니다.

### 3-2. GitHub Repository Secret 추가

1. GitHub에서 이 저장소를 엽니다.
2. **Settings → Secrets and variables → Actions → New repository secret** 으로 이동합니다.
3. 다음과 같이 입력:
   - **Name**: `ANTHROPIC_ADMIN_KEY`
   - **Secret**: 3-1에서 복사한 키 값
4. **Add secret** 클릭.

### 3-3. GitHub Pages 활성화

1. 저장소의 **Settings → Pages** 로 이동합니다.
2. **Source**를 `Deploy from a branch`로 설정합니다.
3. **Branch**를 `main`, 폴더를 `/docs`로 선택하고 **Save**.
4. 약 1~2분 후 `https://<your-account>.github.io/claude-usage-dashboard/` 에서 대시보드가 열립니다.
   - 이 저장소 기준: https://kkmwkk.github.io/claude-usage-dashboard/

### 3-4. 첫 데이터 수집 (수동 실행)

매일 자동 실행을 기다리지 않고 즉시 데이터를 보고 싶다면:

1. **Actions** 탭으로 이동합니다.
2. 좌측의 **Daily Collect** 워크플로우를 선택합니다.
3. 우측 **Run workflow** 버튼 → 브랜치 `main` 그대로 두고 (선택적으로 `date` 필드에 `YYYY-MM-DD` 형식으로 특정 날짜 입력 가능) → **Run workflow**.
4. 실행이 끝나면 `data/` 폴더에 JSON이 자동 커밋되고, 대시보드를 새로고침하면 표시됩니다.

> 며칠치 데이터를 한 번에 채우고 싶다면, `Run workflow`를 날짜를 바꿔가며 여러 번 실행하면 됩니다.

---

## 4. 로컬 개발

```bash
# 의존성 설치
npm install

# 타입 체크
npm run typecheck

# 수동으로 한 번 수집 (어제 데이터)
ANTHROPIC_ADMIN_KEY=sk-ant-admin-... npm run collect

# 특정 날짜 수집
ANTHROPIC_ADMIN_KEY=sk-ant-admin-... npx ts-node scripts/collect.ts --date 2026-05-10

# 대시보드 로컬 미리보기 (http://localhost:8080)
npm run serve
```

로컬에서는 `docs/data/index.json`과 `docs/data/YYYY-MM-DD.json`이 실제로 있어야 차트가 그려집니다. `npm run collect`를 한 번 돌리거나, Actions가 만든 결과를 `git pull` 받으면 됩니다.

---

## 5. 데이터 구조

### `docs/data/index.json`
모든 수집된 날짜의 인덱스. 대시보드가 가장 먼저 이 파일을 읽어 날짜 셀렉터를 채웁니다.

```json
{
  "dates": ["2026-05-09", "2026-05-10", "2026-05-11"],
  "last_updated": "2026-05-11T00:00:00Z"
}
```

### `docs/data/YYYY-MM-DD.json`
해당 날짜의 팀원별 사용량 원본 데이터.

```json
{
  "date": "2026-05-10",
  "fetched_at": "2026-05-11T00:00:00Z",
  "data": [
    {
      "actor": { "email_address": "user@company.com" },
      "core_metrics": {
        "num_sessions": 12,
        "lines_of_code": { "added": 543, "removed": 234 }
      },
      "model_breakdown": [
        {
          "model": "claude-opus-4-7",
          "tokens": { "input": 12345, "output": 6789, "cache_read": 4321 },
          "estimated_cost": { "amount": 250, "currency": "USD" }
        }
      ]
    }
  ]
}
```

- `estimated_cost.amount`는 USD **cents 단위**로 들어옵니다 (대시보드에서 `/100`으로 변환).
- 페이지네이션이 있는 경우 collect 스크립트가 `has_more` / `next_page`를 따라가며 모두 합쳐 저장합니다.

---

## 6. 디렉터리 구조

```
claude-usage-dashboard/
├── .github/workflows/daily-collect.yml   # 매일 자동 수집 + 커밋/푸시
├── scripts/collect.ts                    # API 호출 → JSON 저장
├── docs/                                  # GitHub Pages 소스 (Pages가 이 폴더를 루트로 서빙)
│   ├── index.html
│   ├── style.css
│   ├── app.js
│   └── data/                              # 수집 결과 (Actions가 자동으로 채움)
│       └── .gitkeep
├── package.json
├── tsconfig.json
├── .gitignore
└── README.md
```

---

## 7. 자주 묻는 질문

**Q. 일반 API 키로는 안 되나요?**
A. 안 됩니다. Usage Report API는 Admin Key로만 호출 가능합니다. `console.anthropic.com → Settings → API Keys → Create Admin Key`로 별도 발급해야 합니다.

**Q. 데이터가 안 보입니다.**
A. 다음을 순서대로 확인하세요.
- `Actions` 탭에서 `Daily Collect` 실행 로그가 성공했는지
- `docs/data/` 폴더에 JSON 파일이 커밋되어 있는지
- `Settings → Pages` 에서 Source가 `main / docs` 인지
- 브라우저에서 `https://<account>.github.io/claude-usage-dashboard/data/index.json` 가 직접 열리는지

**Q. 자동 실행 시간을 바꾸고 싶어요.**
A. `.github/workflows/daily-collect.yml`의 `cron: "0 0 * * *"` 부분을 수정하면 됩니다 (UTC 기준).

**Q. 비용 단위가 이상해요.**
A. Anthropic Admin API의 `estimated_cost.amount`는 USD cents 단위입니다. 대시보드는 자동으로 `/100`해서 달러로 표시합니다.

---

## 8. 라이선스

MIT
