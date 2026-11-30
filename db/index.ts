import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

type RuntimeEnv = {
  DB?: D1Database;
  INVITE_PEPPER?: string;
  OPENAI_API_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_CLIENT_EMAIL?: string;
  FIREBASE_PRIVATE_KEY?: string;
  REVENUECAT_SECRET_KEY?: string;
  REVENUECAT_WEBHOOK_SECRET?: string;
};

export function getD1(): D1Database {
  const db = (env as unknown as RuntimeEnv).DB;
  if (!db) throw new Error("Cloudflare D1 binding `DB` is unavailable.");
  return db;
}

export function getDb() {
  return drizzle(getD1(), { schema });
}

export function getInvitePepper(): string | null {
  return (env as unknown as RuntimeEnv).INVITE_PEPPER ?? null;
}

export function getOpenAIApiKey(): string | null {
  return (
    (env as unknown as RuntimeEnv).OPENAI_API_KEY ??
    (typeof process !== "undefined" ? process.env.OPENAI_API_KEY : undefined) ??
    null
  );
}

export function getRevenueCatSecrets() {
  const runtime = env as unknown as RuntimeEnv;
  return {
    apiKey: runtime.REVENUECAT_SECRET_KEY ?? null,
    webhookSecret: runtime.REVENUECAT_WEBHOOK_SECRET ?? null,
  };
}

export function getFirebaseProjectId(): string | null {
  return (env as unknown as RuntimeEnv).FIREBASE_PROJECT_ID ?? null;
}

export function getFirebaseMessagingCredentials() {
  const runtime = env as unknown as RuntimeEnv;
  return {
    projectId: runtime.FIREBASE_PROJECT_ID ?? null,
    clientEmail: runtime.FIREBASE_CLIENT_EMAIL ?? null,
    privateKey: runtime.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n") ?? null,
  };
}

export function getVapidKeys() {
  const runtime = env as unknown as RuntimeEnv;
  const publicKey = runtime.VAPID_PUBLIC_KEY ?? null;
  const privateKey = runtime.VAPID_PRIVATE_KEY ?? null;
  const subject = runtime.VAPID_SUBJECT ?? "mailto:jhjdev1115@gmail.com";
  return { publicKey, privateKey, subject };
}

let initialized: Promise<void> | null = null;

export function ensureDatabase(): Promise<void> {
  if (initialized) return initialized;
  initialized = initializeDatabase().catch((error) => {
    initialized = null;
    throw error;
  });
  return initialized;
}

const dutyColumns =
  "id, user_id, type, roster_month, start_date, end_date, start_at, end_at, event_tz, flight_no, dep_airport, arr_airport, aircraft, layover_city, hotel_name, note, version, created_at, updated_at, deleted_at";
const dutyIndexes = [
  "CREATE INDEX IF NOT EXISTS idx_duties_user_roster ON duties(user_id, roster_month)",
  "CREATE INDEX IF NOT EXISTS idx_duties_user_start_date ON duties(user_id, start_date)",
  "CREATE INDEX IF NOT EXISTS idx_duties_user_start_at ON duties(user_id, start_at)",
];
const dutiesDdl = (table: string) => `CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      type TEXT NOT NULL CHECK (type IN ('flight','standby','off','layover','training','leave','custom')),
      roster_month TEXT NOT NULL,
      start_date TEXT,
      end_date TEXT,
      start_at TEXT,
      end_at TEXT,
      event_tz TEXT,
      flight_no TEXT,
      dep_airport TEXT,
      arr_airport TEXT,
      aircraft TEXT,
      layover_city TEXT,
      hotel_name TEXT,
      note TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      title TEXT
    )`;

async function initializeDatabase() {
  const db = getD1();
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS profiles (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT CHECK (role IN ('crew','partner') OR role IS NULL),
      airline TEXT,
      base_airport TEXT,
      schedule_tz TEXT NOT NULL DEFAULT 'Asia/Seoul',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deletion_requested_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS subscriptions (
      user_id TEXT PRIMARY KEY REFERENCES profiles(user_id),
      plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','pro')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trialing','canceled','expired')),
      provider TEXT,
      product_id TEXT,
      current_period_end TEXT,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(dutiesDdl("duties")),
    db.prepare(`CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT PRIMARY KEY REFERENCES profiles(user_id),
      all_enabled INTEGER NOT NULL DEFAULT 1,
      own_flight_pre INTEGER NOT NULL DEFAULT 1,
      partner_flight_pre INTEGER NOT NULL DEFAULT 1,
      partner_flight_post INTEGER NOT NULL DEFAULT 1,
      roster_changed INTEGER NOT NULL DEFAULT 1,
      shared_off_d1 INTEGER NOT NULL DEFAULT 1,
      hide_details INTEGER NOT NULL DEFAULT 1,
      notification_tz TEXT NOT NULL DEFAULT 'auto',
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS invite_codes (
      id TEXT PRIMARY KEY,
      issuer_user_id TEXT NOT NULL REFERENCES profiles(user_id),
      code_hash TEXT NOT NULL,
      code_hint TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      used_at TEXT,
      revoked_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS connections (
      id TEXT PRIMARY KEY,
      user_low_id TEXT NOT NULL REFERENCES profiles(user_id),
      user_high_id TEXT NOT NULL REFERENCES profiles(user_id),
      status TEXT NOT NULL DEFAULT 'active',
      linked_at TEXT NOT NULL,
      unlinked_at TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_user_id TEXT NOT NULL REFERENCES profiles(user_id),
      blocked_user_id TEXT NOT NULL REFERENCES profiles(user_id),
      created_at TEXT NOT NULL,
      CHECK (blocker_user_id != blocked_user_id)
    )`),
    // 마이그레이션(0000)과 같은 모양: PK 대신 유니크 인덱스
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_user_blocks_pair ON user_blocks(blocker_user_id, blocked_user_id)",
    ),
    db.prepare(`CREATE TABLE IF NOT EXISTS active_memberships (
      user_id TEXT PRIMARY KEY REFERENCES profiles(user_id),
      connection_id TEXT NOT NULL REFERENCES connections(id),
      created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS city_reviews (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      airport TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, airport)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS review_reports (
      review_id TEXT NOT NULL REFERENCES city_reviews(id),
      reporter_user_id TEXT NOT NULL REFERENCES profiles(user_id),
      created_at TEXT NOT NULL,
      PRIMARY KEY (review_id, reporter_user_id)
    )`),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_city_reviews_airport ON city_reviews(airport, created_at)",
    ),
    db.prepare(`CREATE TABLE IF NOT EXISTS roster_imports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      created_at TEXT NOT NULL
    )`),
    // 같은 로스터로 여러 계정이 승무원 인증을 받지 못하게, 먼저 등록한 계정만 남긴다
    db.prepare(`CREATE TABLE IF NOT EXISTS roster_fingerprints (
      hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      created_at TEXT NOT NULL
    )`),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_roster_fingerprints_user ON roster_fingerprints(user_id)",
    ),
    // 인증에 쓴 로스터의 비행을 한 편씩 남긴다. 한 줄만 고친 같은 로스터를 알아보는 데 쓴다.
    db.prepare(`CREATE TABLE IF NOT EXISTS roster_flights (
      hash TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      PRIMARY KEY (hash, user_id)
    )`),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_roster_flights_user ON roster_flights(user_id)",
    ),
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS native_push_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(user_id),
      token TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android','ios')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS notification_deliveries (
      id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id),
      event_key TEXT NOT NULL,
      sent_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS native_notification_deliveries (
      id TEXT PRIMARY KEY,
      token_id TEXT NOT NULL REFERENCES native_push_tokens(id),
      event_key TEXT NOT NULL,
      sent_at TEXT NOT NULL
    )`),
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_invite_codes_hash ON invite_codes(code_hash)",
    ),
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_native_push_token ON native_push_tokens(token)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_native_push_user ON native_push_tokens(user_id)",
    ),
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_native_delivery_once ON native_notification_deliveries(token_id, event_key)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_invite_codes_issuer_active ON invite_codes(issuer_user_id, expires_at)",
    ),
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_connections_pair ON connections(user_low_id, user_high_id)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_connections_low_status ON connections(user_low_id, status)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_connections_high_status ON connections(user_high_id, status)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks(blocked_user_id)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_subscriptions_plan_status ON subscriptions(plan, status)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_active_memberships_connection ON active_memberships(connection_id)",
    ),
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions(endpoint)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id)",
    ),
    db.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_deliveries_once ON notification_deliveries(subscription_id, event_key)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS idx_notification_deliveries_sent ON notification_deliveries(sent_at)",
    ),
    ...dutyIndexes.map((sql) => db.prepare(sql)),
  ]);
  // SQLite는 CHECK를 못 고쳐서, 'custom' 유형이 없는 예전 duties 테이블은 한 번 새로 만든다
  const current = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'duties'")
    .first<{ sql: string }>();
  if (current && !current.sql.includes("'custom'")) {
    await db.batch([
      db.prepare("DROP TABLE IF EXISTS duties_new"),
      db.prepare(dutiesDdl("duties_new")),
      db.prepare(
        `INSERT INTO duties_new (${dutyColumns}) SELECT ${dutyColumns} FROM duties`,
      ),
      db.prepare("DROP TABLE duties"),
      db.prepare("ALTER TABLE duties_new RENAME TO duties"),
      ...dutyIndexes.map((sql) => db.prepare(sql)),
    ]);
  }
  await db.prepare("PRAGMA optimize").run();
}
