import {
  FREE_ROSTER_IMPORTS,
  freeRosterImportsLeft,
  isVerifiedCrew,
  getSubscription,
  prepareRequest,
  rows,
  isValidDate,
  isValidLocalDateTime,
} from "../../_lib";
import { notifyPartnerRosterChanged } from "../../_push";

type ImportItem = {
  sourceCode?: string;
  type?: string;
  startDate?: string;
  endDate?: string;
  startAt?: string;
  endAt?: string;
  flightNo?: string;
  depAirport?: string;
  arrAirport?: string;
  aircraft?: string;
  layoverCity?: string;
  hotelName?: string;
  note?: string;
};

type ExistingDuty = {
  type: string;
  start_date: string | null;
  end_date: string | null;
  start_at: string | null;
  end_at: string | null;
  flight_no: string | null;
  dep_airport: string | null;
  arr_airport: string | null;
};

const allowed = new Set(["flight", "off", "training"]);

function clean(value: unknown, max = 300): string {
  return String(value ?? "").trim().slice(0, max);
}

function duplicateKey(item: {
  type: string;
  startDate: string;
  endDate: string;
  startAt: string;
  endAt: string;
  flightNo: string;
  depAirport: string;
  arrAirport: string;
}) {
  return [
    item.type,
    item.startDate,
    // 손으로 넣은 하루짜리 휴무는 종료일이 시작일과 같고, 로스터는 종료일이 비어 있다. 같은 일정으로 본다.
    item.endDate === item.startDate ? "" : item.endDate,
    item.startAt,
    item.endAt,
    // 예전 앱은 휴무·교육에도 출발 공항 "DOH"를 넣어 보냈다. 비행이 아니면 공항·편명은 비교하지 않는다.
    ...(item.type === "flight" ? [item.flightNo, item.depAirport, item.arrAirport] : ["", "", ""]),
  ].join("|");
}

function existingKey(item: ExistingDuty) {
  return duplicateKey({
    type: item.type,
    startDate: item.start_date ?? "",
    endDate: item.end_date ?? "",
    startAt: item.start_at ?? "",
    endAt: item.end_at ?? "",
    flightNo: item.flight_no ?? "",
    depAirport: item.dep_airport ?? "",
    arrAirport: item.arr_airport ?? "",
  });
}

const MIN_FLIGHTS_TO_VERIFY = 3;
const SAME_ROSTER_RATIO = 0.8;

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// 일정 내용만으로 만든 단방향 해시. 원본 일정을 되돌려 알 수 없고 같은 로스터인지만 비교한다.
async function rosterHash(
  items: { type: string; startDate: string; startAt: string; flightNo: string; depAirport: string; arrAirport: string }[],
) {
  const text = items
    .map((item) =>
      [item.type, item.startDate, item.startAt, item.flightNo, item.depAirport, item.arrAirport].join("|"),
    )
    .sort()
    .join("\n");
  return sha256(text);
}

export async function POST(request: Request) {
  try {
    const context = await prepareRequest(request);
    if (context instanceof Response) return context;
    const profile = await context.db
      .prepare("SELECT role, schedule_tz FROM profiles WHERE user_id = ?")
      .bind(context.user.userId)
      .first<{ role: string | null; schedule_tz: string }>();
    if (profile?.role !== "crew")
      return Response.json(
        { error: "승무원 프로필에서만 로스터를 등록할 수 있어요." },
        { status: 403 },
      );

    const subscription = await getSubscription(context.db, context.user.userId);
    const free = subscription.plan !== "pro";
    // 인증 전에는 횟수를 따지지 않는다. 안 그러면 인증에 실패한 계정이 영영 못 들어온다.
    const verified = await isVerifiedCrew(context.db, context.user.userId);
    if (free && verified && (await freeRosterImportsLeft(context.db, context.user.userId)) <= 0)
      return Response.json(
        {
          error: `무료 로스터 등록 ${FREE_ROSTER_IMPORTS}회를 모두 사용했어요. Pro에서 계속 쓸 수 있어요.`,
        },
        { status: 402 },
      );

    const body = (await request.json()) as { items?: ImportItem[] };
    if (!Array.isArray(body.items) || body.items.length === 0)
      return Response.json(
        { error: "등록할 일정을 선택해주세요." },
        { status: 422 },
      );
    if (body.items.length > 100)
      return Response.json(
        { error: "한 번에 최대 100개의 일정만 등록할 수 있어요." },
        { status: 422 },
      );

    let incomplete = 0;
    const normalized = body.items.flatMap((item) => {
      const type = clean(item.type, 20);
      if (!allowed.has(type)) {
        incomplete += 1;
        return [];
      }
      const suppliedStartDate = clean(item.startDate, 10);
      const suppliedEndDate = clean(item.endDate, 10);
      const suppliedStartAt = clean(item.startAt, 16);
      const suppliedEndAt = clean(item.endAt, 16);
      let startDate = "";
      let endDate = "";
      let startAt = "";
      let endAt = "";

      startDate = isValidDate(suppliedStartDate)
        ? suppliedStartDate
        : isValidLocalDateTime(suppliedStartAt)
          ? suppliedStartAt.slice(0, 10)
          : "";
      endDate = isValidDate(suppliedEndDate) ? suppliedEndDate : "";
      startAt = isValidLocalDateTime(suppliedStartAt) ? suppliedStartAt : "";
      endAt = isValidLocalDateTime(suppliedEndAt) ? suppliedEndAt : "";
      if (startAt) startDate = "";
      if (endAt) endDate = "";
      if (endDate && endDate < startDate) endDate = "";

      if (!startDate && !startAt) {
        incomplete += 1;
        return [];
      }
      const requestedDep = clean(item.depAirport, 3).toUpperCase();
      const requestedArr = clean(item.arrAirport, 3).toUpperCase();
      const depAirport = type === "flight" && /^[A-Z]{3}$/.test(requestedDep)
        ? requestedDep
        : "";
      const arrAirport = type === "flight" && /^[A-Z]{3}$/.test(requestedArr)
        ? requestedArr
        : "";
      return [{
        type,
        startDate,
        endDate,
        startAt,
        endAt,
        flightNo: type === "flight" ? clean(item.flightNo, 12).toUpperCase() : "",
        depAirport,
        arrAirport,
        aircraft: "",
        layoverCity: "",
        hotelName: "",
        note: "",
      }];
    });

    const now = new Date().toISOString();
    // 인증 전 승무원만 계정당 로스터 하나를 인증 근거(지문)로 남긴다.
    // 일정이 전부 중복이어도 남겨야, 같은 계정이 같은 로스터를 다시 올려 인증받을 수 있다.
    // 다른 계정이 먼저 쓴 로스터는 hash가 겹쳐 무시된다. 한두 줄짜리는 누구와도 겹칠 수 있어서 쓰지 않는다.
    let countsAsImport = verified;
    const flights = normalized.filter((item) => item.type === "flight");
    if (!verified && flights.length >= MIN_FLIGHTS_TO_VERIFY) {
      // 한두 줄만 빼거나 고친 남의 로스터를 막는다: 비행의 80% 이상이 다른 한 계정의 것과 같으면 같은 로스터로 본다.
      // shortcut: D1은 쿼리당 변수 100개까지라 비행 90편까지만 비교한다. 한 달 로스터는 그보다 훨씬 적다.
      const flightHashes = await Promise.all(
        flights
          .slice(0, 90)
          .map((item) =>
            sha256([item.startAt.slice(0, 10), item.flightNo, item.depAirport, item.arrAirport].join("|")),
          ),
      );
      const closest = await context.db
        .prepare(
          `SELECT COUNT(*) AS shared FROM roster_flights
           WHERE hash IN (${flightHashes.map(() => "?").join(",")}) AND user_id != ?
           GROUP BY user_id ORDER BY shared DESC LIMIT 1`,
        )
        .bind(...flightHashes, context.user.userId)
        .first<{ shared: number }>();
      const copied = (closest?.shared ?? 0) >= flightHashes.length * SAME_ROSTER_RATIO;
      const claimed = copied
        ? null
        : await context.db
            .prepare(
              `INSERT OR IGNORE INTO roster_fingerprints (hash, user_id, created_at)
               SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM roster_fingerprints WHERE user_id = ?)`,
            )
            .bind(await rosterHash(normalized), context.user.userId, now, context.user.userId)
            .run();
      countsAsImport = claimed?.meta.changes === 1;
      if (countsAsImport)
        await context.db.batch(
          flightHashes.map((hash) =>
            context.db
              .prepare("INSERT OR IGNORE INTO roster_flights (hash, user_id) VALUES (?, ?)")
              .bind(hash, context.user.userId),
          ),
        );
    }

    const existing = rows(
      await context.db
        .prepare(
          `SELECT type, start_date, end_date, start_at, end_at, flight_no, dep_airport, arr_airport
           FROM duties WHERE user_id = ? AND deleted_at IS NULL`,
        )
        .bind(context.user.userId)
        .all<ExistingDuty>(),
    );
    const seen = new Set(existing.map(existingKey));
    let duplicates = 0;
    const fresh = normalized.filter((item) => {
      const key = duplicateKey(item);
      if (seen.has(key)) {
        duplicates += 1;
        return false;
      }
      seen.add(key);
      return true;
    });
    const firstDate =
      fresh[0]?.startDate ||
      fresh[0]?.startAt.slice(0, 10) ||
      normalized[0]?.startDate ||
      normalized[0]?.startAt.slice(0, 10) ||
      "";
    const month = firstDate.slice(0, 7);
    if (fresh.length === 0)
      return Response.json({
        imported: 0,
        skipped: duplicates + incomplete,
        duplicates,
        incomplete,
        month,
      });

    const statements = fresh.map((item) => {
      const firstDate = item.startDate || item.startAt.slice(0, 10);
      const rosterMonth = `${firstDate.slice(0, 7)}-01`;
      return context.db
        .prepare(
          `INSERT INTO duties (id, user_id, type, roster_month, start_date, end_date, start_at, end_at, event_tz, flight_no, dep_airport, arr_airport, aircraft, layover_city, hotel_name, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(),
          context.user.userId,
          item.type,
          rosterMonth,
          item.startDate || null,
          item.endDate || null,
          item.startAt || null,
          item.endAt || null,
          item.type === "flight" ? "airport-local" : profile.schedule_tz,
          item.flightNo || null,
          item.depAirport || null,
          item.arrAirport || null,
          item.aircraft || null,
          item.layoverCity || null,
          item.hotelName || null,
          item.note || null,
          now,
          now,
        );
    });
    // 실제로 일정이 등록된 경우에만 무료 횟수를 쓴다. 인증 전 실패한 시도는 세지 않는다.
    await context.db.batch([
      ...statements,
      ...(countsAsImport
        ? [
            context.db
              .prepare("INSERT INTO roster_imports (id, user_id, created_at) VALUES (?, ?, ?)")
              .bind(crypto.randomUUID(), context.user.userId, now),
          ]
        : []),
    ]);
    await notifyPartnerRosterChanged(context.db, context.user.userId);
    return Response.json({
      imported: fresh.length,
      skipped: duplicates + incomplete,
      duplicates,
      incomplete,
      month,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "로스터를 등록하지 못했어요.";
    const validation = /번째|등록할 일정|최대 100/.test(message);
    if (!validation) console.error(message);
    return Response.json(
      { error: validation ? message : "로스터를 등록하지 못했어요." },
      { status: validation ? 422 : 500 },
    );
  }
}
