/**
 * 실제 브라우저로 화면 흐름 검수.
 * - 로그인: page.tsx의 E2E 우회(localhost + localStorage 플래그)로 Firebase 없이 진입
 * - 서버: localhost에서는 토큰 없는 요청을 local-development-user로 처리 (_lib.ts 기존 동작)
 * - 매 테스트마다 계정 삭제 API로 초기화 → 항상 "첫 실행" 상태에서 시작
 * - 콘솔 에러·화면 크래시·API 5xx가 하나라도 나오면 실패
 */
import { expect, test, type Page } from "@playwright/test";

function watchProblems(page: Page) {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`화면 크래시: ${error.message}`));
  page.on("console", (message) => {
    // "Failed to load resource"는 의도된 4xx에도 브라우저가 찍는 줄. 5xx는 아래 response에서 따로 잡는다.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource"))
      problems.push(`console.error: ${message.text()}`);
  });
  page.on("response", (response) => {
    // 503은 "푸시 서버 키 미설정" 같은 의도된 설정 안내라서 제외
    if (response.url().includes("/api/") && response.status() >= 500 && response.status() !== 503)
      problems.push(`API ${response.status()}: ${response.request().method()} ${response.url()}`);
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes("/api/"))
      problems.push(`API 요청 실패: ${request.method()} ${request.url()} (${request.failure()?.errorText})`);
  });
  return problems;
}

// 승무원 인증용 로스터 (비행 3편). E2E에는 실제 PDF가 없어서 등록 API로 바로 보낸다.
const verifyRoster = [3, 6, 9].map((day) => ({
  type: "flight",
  startAt: `2026-11-0${day}T08:30`,
  endAt: `2026-11-0${day}T13:10`,
  flightNo: `10${day}`,
  depAirport: "DOH",
  arrAirport: "LHR",
}));

async function fillProfile(page: Page, role: "승무원" | "친구", name: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "CrewSync 시작하기" }).click();
  await expect(page.getByRole("heading", { name: "어떻게 사용하시나요?" })).toBeVisible();
  // 승무원 카드 설명에도 "친구"가 들어가서, 굵은 제목(strong)으로 정확히 고름
  await page
    .getByRole("button")
    .filter({ has: page.getByText(role, { exact: true }) })
    .click();
  await page.getByRole("button", { name: "다음", exact: true }).click();
  await expect(page.getByRole("heading", { name: "기본 정보를 알려주세요" })).toBeVisible();
  await page.getByLabel("표시 이름").fill(name);
}

/** 승무원 온보딩 → 인증 화면 확인 → 로스터 등록으로 인증 → 메인 화면 */
async function onboard(page: Page, name: string) {
  await fillProfile(page, "승무원", name);
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  await expect(page.getByRole("heading", { name: "내 로스터 PDF로 승무원 인증을 해주세요" })).toBeVisible();
  const imported = await page.request.post("/api/roster/import", { data: { items: verifyRoster } });
  expect(imported.ok(), `인증용 로스터 등록 실패 (${imported.status()})`).toBe(true);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "주요 메뉴" })).toBeVisible();
}

// 하단 탭: 홈/캘린더/후기/친구. 설정은 헤더 톱니(홈·캘린더·후기 화면에만 있음)라서 홈을 거쳐 연다.
async function openTab(page: Page, tab: "홈" | "캘린더" | "후기" | "친구" | "설정") {
  const nav = page.getByRole("navigation", { name: "주요 메뉴" });
  if (tab !== "설정") return nav.getByRole("button", { name: tab }).click();
  await nav.getByRole("button", { name: "홈" }).click();
  await page.locator("header.app-header").getByRole("button", { name: "설정" }).click();
}

let problems: string[] = [];

test.beforeEach(async ({ page, request }) => {
  const reset = await request.delete("/api/account");
  expect(reset.ok(), `로컬 계정 초기화 실패 (${reset.status()}) — DELETE /api/account 확인`).toBe(true);
  await page.addInitScript(() => window.localStorage.setItem("crewsync-e2e-auth", "1"));
  problems = watchProblems(page);
});

test.afterEach(() => {
  expect(problems, "화면/콘솔/API 문제 발견").toEqual([]);
});

test("첫 실행 → 승무원 온보딩 → 캘린더 진입", async ({ page }) => {
  await onboard(page, "테스트승무원");
  await openTab(page, "캘린더");
  await expect(page.getByRole("button", { name: "다음 달" })).toBeVisible();
});

test("친구(partner)는 초대 코드 없이 시작할 수 없고, 틀린 코드는 안내만 한다", async ({ page }) => {
  await fillProfile(page, "친구", "테스트친구");
  const start = page.getByRole("button", { name: "시작하기", exact: true });
  await expect(start).toBeDisabled();
  await page.getByLabel("승무원 초대 코드").fill("ABCD-EFGH");
  await start.click();
  await expect(page.getByText("사용할 수 없는 코드예요.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "주요 메뉴" })).toHaveCount(0);
});

test("새로고침해도 온보딩을 다시 보여주지 않는다", async ({ page }) => {
  await onboard(page, "새로고침");
  await page.reload();
  await expect(page.getByRole("navigation", { name: "주요 메뉴" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "어떻게 사용하시나요?" })).toHaveCount(0);
});

test("하단 탭(홈/캘린더/후기/친구)·설정 이동 시 크래시·에러 없음", async ({ page }) => {
  await onboard(page, "탭이동");
  const nav = page.getByRole("navigation", { name: "주요 메뉴" });
  for (const tab of ["친구", "설정", "캘린더", "후기", "설정", "친구", "홈"] as const) {
    await openTab(page, tab);
    await expect(nav).toBeVisible();
  }
});

test("달 이동을 빠르게 연타해도 에러 없음", async ({ page }) => {
  await onboard(page, "달이동");
  await openTab(page, "캘린더");
  const next = page.getByRole("button", { name: "다음 달" });
  const prev = page.getByRole("button", { name: "이전 달" });
  for (let index = 0; index < 6; index += 1) await next.click();
  for (let index = 0; index < 12; index += 1) await prev.click();
  await page.waitForLoadState("networkidle");
});

test("이름 입력칸은 20자에서 막힌다", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "CrewSync 시작하기" }).click();
  await page.getByRole("button", { name: "다음", exact: true }).click();
  const input = page.getByLabel("표시 이름");
  await input.fill("");
  await input.pressSequentially("가".repeat(30));
  await expect(input).toHaveValue("가".repeat(20));
});

test("가로 스크롤(화면 넘침)이 생기지 않는다", async ({ page }) => {
  await onboard(page, "레이아웃");
  for (const tab of ["홈", "캘린더", "후기", "친구", "설정"] as const) {
    await openTab(page, tab);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${tab} 탭에서 ${overflow}px 넘침`).toBeLessThanOrEqual(1);
  }
});
