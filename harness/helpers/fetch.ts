/**
 * 외부 네트워크 차단 + 기록.
 * 테스트가 routes에 등록하지 않은 주소로 fetch하면 즉시 실패 → "몰래 외부 호출" 버그를 잡음.
 */
type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

export const fetchMock = {
  calls: [] as { url: string; init?: RequestInit }[],
  routes: [] as [RegExp, Handler][],
  reset() {
    this.calls = [];
    this.routes = [];
  },
  on(pattern: RegExp, handler: Handler) {
    this.routes.push([pattern, handler]);
  },
  callsTo(pattern: RegExp) {
    return this.calls.filter((call) => pattern.test(call.url));
  },
};

export async function mockedFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url =
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  fetchMock.calls.push({ url, init });
  const route = fetchMock.routes.find(([pattern]) => pattern.test(url));
  if (!route) throw new Error(`[harness] 예상하지 못한 외부 요청: ${url}`);
  return route[1](url, init);
}
