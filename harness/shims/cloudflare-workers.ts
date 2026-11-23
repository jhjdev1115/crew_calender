/**
 * `cloudflare:workers` 모듈 대체품. vitest.config.ts의 alias로 연결됨.
 * 앱 코드(db/index.ts)가 읽는 env 바인딩을 테스트 값으로 채운다.
 */
import { FakeD1 } from "./d1";

export const TEST_FIREBASE_PROJECT_ID = "crewsync-test";

const defaults = {
  INVITE_PEPPER: "harness-invite-pepper",
  FIREBASE_PROJECT_ID: TEST_FIREBASE_PROJECT_ID,
  VAPID_SUBJECT: "mailto:test@crewsync.test",
} as const;

export const env: Record<string, unknown> & { DB: FakeD1 } = {
  DB: new FakeD1(),
  ...defaults,
};

/** 테스트가 바꾼 env 값을 기본으로 되돌림 (DB 인스턴스는 유지) */
export function resetEnv() {
  for (const key of Object.keys(env)) {
    if (key !== "DB") delete env[key];
  }
  Object.assign(env, defaults);
}
