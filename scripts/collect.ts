/**
 * collect.ts
 *
 * Claude Code Analytics API에서 어제 날짜의 팀 사용량 데이터를 수집하여
 * data/YYYY-MM-DD.json 파일로 저장하고, data/index.json 인덱스를 갱신한다.
 *
 * 실행:
 *   ANTHROPIC_ADMIN_KEY=sk-ant-admin-... npx ts-node scripts/collect.ts
 *   ANTHROPIC_ADMIN_KEY=... npx ts-node scripts/collect.ts --date 2026-05-10
 */

import * as fs from "fs";
import * as path from "path";

interface ClaudeCodeUsageItem {
  actor?: {
    email_address?: string;
    type?: string;
  };
  core_metrics?: {
    num_sessions?: number;
    lines_of_code?: {
      added?: number;
      removed?: number;
    };
  };
  model_breakdown?: Array<{
    model?: string;
    tokens?: {
      input?: number;
      output?: number;
      cache_read?: number;
      cache_creation?: number;
    };
    estimated_cost?: {
      amount?: number;
      currency?: string;
    };
  }>;
  [key: string]: unknown;
}

interface ApiPage {
  data?: ClaudeCodeUsageItem[];
  has_more?: boolean;
  next_page?: string | null;
  [key: string]: unknown;
}

interface DataIndex {
  dates: string[];
  last_updated: string;
}

const ROOT = path.resolve(__dirname, "..");
// GitHub Pages가 docs/ 폴더를 루트로 서빙하므로, 데이터도 docs/data/ 안에 저장해야
// 브라우저에서 /claude-usage-dashboard/data/*.json 으로 접근 가능합니다.
const DATA_DIR = path.join(ROOT, "docs", "data");
const API_BASE = "https://api.anthropic.com/v1/organizations/usage_report/claude_code";
const API_VERSION = "2023-06-01";

function parseArgs(argv: string[]): { date?: string } {
  const args: { date?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--date" && argv[i + 1]) {
      args.date = argv[i + 1];
      i++;
    }
  }
  return args;
}

function yesterdayISO(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function isValidDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

async function fetchPage(targetDate: string, apiKey: string, pageToken?: string): Promise<ApiPage> {
  const url = new URL(API_BASE);
  url.searchParams.set("starting_at", targetDate);
  url.searchParams.set("limit", "100");
  if (pageToken) {
    url.searchParams.set("page", pageToken);
  }

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: {
      "anthropic-version": API_VERSION,
      "x-api-key": apiKey,
      "content-type": "application/json",
    },
  });

  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (_) {
    body = { raw: text };
  }

  if (!res.ok) {
    const status = res.status;
    if (status === 401 || status === 403) {
      throw new Error(
        `[${status}] 인증 실패: ANTHROPIC_ADMIN_KEY가 잘못되었거나 권한이 부족합니다. ` +
          `console.anthropic.com → Settings → API Keys에서 Admin Key를 발급했는지 확인하세요. ` +
          `응답: ${JSON.stringify(body)}`,
      );
    }
    if (status === 429) {
      throw new Error(
        `[429] 레이트 리밋 초과. 잠시 후 다시 시도하세요. 응답: ${JSON.stringify(body)}`,
      );
    }
    if (status >= 500) {
      throw new Error(
        `[${status}] Anthropic 서버 에러. 잠시 후 다시 시도하세요. 응답: ${JSON.stringify(body)}`,
      );
    }
    throw new Error(`[${status}] API 호출 실패. 응답: ${JSON.stringify(body)}`);
  }

  return (body || {}) as ApiPage;
}

async function collectForDate(targetDate: string, apiKey: string): Promise<ClaudeCodeUsageItem[]> {
  const items: ClaudeCodeUsageItem[] = [];
  let pageToken: string | undefined = undefined;
  let pageNum = 0;
  // 무한 루프 방지 (최대 50 페이지 = 5000 항목)
  const MAX_PAGES = 50;

  do {
    pageNum++;
    if (pageNum > MAX_PAGES) {
      console.warn(`경고: 최대 페이지 수(${MAX_PAGES})에 도달했습니다. 일부 데이터가 누락될 수 있습니다.`);
      break;
    }
    console.log(`  → 페이지 ${pageNum} 가져오는 중${pageToken ? ` (token: ${pageToken.slice(0, 16)}...)` : ""}`);
    const page: ApiPage = await fetchPage(targetDate, apiKey, pageToken);
    if (Array.isArray(page.data)) {
      items.push(...page.data);
    }
    const hasMore = page.has_more === true;
    const next = typeof page.next_page === "string" ? page.next_page : undefined;
    if (hasMore && next) {
      pageToken = next;
    } else {
      pageToken = undefined;
    }
  } while (pageToken);

  return items;
}

function readIndex(): DataIndex {
  const idxPath = path.join(DATA_DIR, "index.json");
  if (!fs.existsSync(idxPath)) {
    return { dates: [], last_updated: new Date().toISOString() };
  }
  try {
    const raw = fs.readFileSync(idxPath, "utf-8");
    const parsed = JSON.parse(raw) as DataIndex;
    if (!Array.isArray(parsed.dates)) parsed.dates = [];
    return parsed;
  } catch (e) {
    console.warn(`index.json 파싱 실패, 새로 시작합니다: ${(e as Error).message}`);
    return { dates: [], last_updated: new Date().toISOString() };
  }
}

function writeIndex(index: DataIndex): void {
  const idxPath = path.join(DATA_DIR, "index.json");
  fs.writeFileSync(idxPath, JSON.stringify(index, null, 2) + "\n", "utf-8");
}

async function main(): Promise<void> {
  const apiKey = process.env.ANTHROPIC_ADMIN_KEY;
  if (!apiKey) {
    console.error("ERROR: ANTHROPIC_ADMIN_KEY 환경 변수가 설정되지 않았습니다.");
    console.error("       export ANTHROPIC_ADMIN_KEY=sk-ant-admin-...");
    process.exit(1);
  }

  const args = parseArgs(process.argv.slice(2));
  const targetDate = args.date || yesterdayISO();
  if (!isValidDate(targetDate)) {
    console.error(`ERROR: 날짜 형식이 잘못되었습니다 (YYYY-MM-DD): ${targetDate}`);
    process.exit(1);
  }

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  console.log(`[collect] 수집 대상 날짜: ${targetDate}`);
  console.log(`[collect] API: ${API_BASE}`);

  let items: ClaudeCodeUsageItem[];
  try {
    items = await collectForDate(targetDate, apiKey);
  } catch (e) {
    console.error(`[collect] 실패: ${(e as Error).message}`);
    process.exit(2);
  }

  console.log(`[collect] 총 ${items.length}개 항목 수신`);

  const fetchedAt = new Date().toISOString();
  const outPath = path.join(DATA_DIR, `${targetDate}.json`);
  const payload = {
    date: targetDate,
    fetched_at: fetchedAt,
    data: items,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
  console.log(`[collect] 저장: ${path.relative(ROOT, outPath)}`);

  // index.json 갱신
  const index = readIndex();
  if (!index.dates.includes(targetDate)) {
    index.dates.push(targetDate);
  }
  index.dates.sort();
  index.last_updated = fetchedAt;
  writeIndex(index);
  console.log(`[collect] 인덱스 갱신: ${index.dates.length}개 날짜`);

  console.log("[collect] 완료");
}

main().catch((e) => {
  console.error("[collect] 처리되지 않은 오류:", e);
  process.exit(99);
});
