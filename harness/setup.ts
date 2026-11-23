/**
 * 모든 유닛/통합 테스트 전에 실행되는 공통 설정.
 *  1) jose 목: Firebase 공개키 대신 "test.<base64url JSON>" 토큰을 해석 (aud/iss는 실제처럼 검사)
 *  2) fetch 차단: 등록 안 된 외부 요청은 실패
 *  3) 테스트마다 DB 행 비우기 + env 원복
 */
import { afterEach, beforeEach, vi } from "vitest";
import { ensureDatabase } from "../db";
import { fetchMock, mockedFetch } from "./helpers/fetch";
import { env, resetEnv } from "./shims/cloudflare-workers";

vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    createRemoteJWKSet: () => async () => {
      throw new Error("[harness] 테스트에서는 원격 공개키를 쓰지 않아요.");
    },
    jwtVerify: async (
      token: string,
      _key: unknown,
      options?: { audience?: string; issuer?: string },
    ) => {
      if (!token.startsWith("test.")) throw new Error("invalid test token");
      const payload = JSON.parse(Buffer.from(token.slice(5), "base64url").toString("utf8"));
      if (options?.audience && payload.aud !== options.audience)
        throw new Error("unexpected aud");
      if (options?.issuer && payload.iss !== options.issuer)
        throw new Error("unexpected iss");
      return { payload, protectedHeader: { alg: "RS256" } };
    },
  };
});

beforeEach(async () => {
  fetchMock.reset();
  vi.stubGlobal("fetch", mockedFetch);
  resetEnv();
  env.DB.clearAllRows();
  await ensureDatabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
});
