/**
 * 라우트 핸들러(GET/POST/...)를 서버 없이 직접 호출하는 헬퍼.
 * 로그인은 setup.ts의 jose 목(mock)이 "test." 토큰을 해석해서 처리한다.
 */
import { TEST_FIREBASE_PROJECT_ID } from "../shims/cloudflare-workers";

export type TestUser = {
  id: string;
  name?: string;
  email?: string;
  verified?: boolean;
  audience?: string;
  provider?: string;
};

export const crew: TestUser = { id: "user-crew", name: "승무원A" };
export const crew2: TestUser = { id: "user-crew-2", name: "승무원B" };
export const partner: TestUser = { id: "user-partner", name: "친구A" };
export const partner2: TestUser = { id: "user-partner-2", name: "친구B" };

export function tokenFor(user: TestUser) {
  const projectId = user.audience ?? TEST_FIREBASE_PROJECT_ID;
  const payload = {
    sub: user.id,
    email: user.email ?? `${user.id}@crewsync.test`,
    email_verified: user.verified ?? true,
    name: user.name,
    firebase: { sign_in_provider: user.provider ?? "google.com" },
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
  };
  return `test.${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}`;
}

type RouteContext = { params: Promise<Record<string, string>> };
// 라우트마다 시그니처가 달라서 느슨하게 받음
type Handler = (request: Request, context: RouteContext) => Response | Promise<Response>;

export type CallOptions = {
  method?: string;
  user?: TestUser | null;
  body?: unknown;
  /** 기본은 프로덕션처럼 보이는 호스트. localhost 우회 테스트할 때만 바꿈 */
  origin?: string;
  params?: Record<string, string>;
  headers?: Record<string, string>;
};

export type ApiResult = {
  status: number;
  // 응답 모양이 라우트마다 달라서 테스트에서 자유롭게 접근
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
};

export async function call(
  handler: (...args: never[]) => unknown,
  path: string,
  options: CallOptions = {},
): Promise<ApiResult> {
  const url = new URL(path, options.origin ?? "https://crewsync.test");
  const headers = new Headers({ "content-type": "application/json", ...options.headers });
  if (options.user) headers.set("authorization", `Bearer ${tokenFor(options.user)}`);
  const request = new Request(url, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const response = await (handler as unknown as Handler)(request, {
    params: Promise.resolve(options.params ?? {}),
  });
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, json };
}
