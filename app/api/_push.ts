import {
  buildPushPayload,
  type PushSubscription,
} from "@block65/webcrypto-web-push";
import { importPKCS8, SignJWT } from "jose";
import { getFirebaseMessagingCredentials, getVapidKeys } from "../../db";
import { airportLocalDateTimeToDate } from "../airport-timezones";
import { rows, toBool } from "./_lib";

type PushRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};
type DutyRow = {
  id: string;
  type: string;
  start_at: string | null;
  end_at: string | null;
  event_tz: string | null;
  flight_no: string | null;
  dep_airport: string | null;
  arr_airport: string | null;
};
type PushMessage = { title: string; body: string; tag: string; url?: string };
type NativePushRow = {
  id: string;
  user_id: string;
  token: string;
  platform: "android" | "ios";
};

let firebaseAccessToken:
  | { value: string; expiresAt: number }
  | null = null;

// 웹 푸시의 Topic 헤더는 URL-safe Base64 32자까지만 허용된다. tag에는 UUID가 들어가 더 길다.
async function pushTopic(tag: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tag));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .slice(0, 32);
}

async function sendSubscription(row: PushRow, message: PushMessage) {
  const vapid = getVapidKeys();
  if (!vapid.publicKey || !vapid.privateKey)
    throw new Error("VAPID keys are unavailable.");
  const subscription: PushSubscription = {
    endpoint: row.endpoint,
    expirationTime: null,
    keys: { p256dh: row.p256dh, auth: row.auth },
  };
  const payload = await buildPushPayload(
    { data: message, options: { ttl: 300, urgency: "high", topic: await pushTopic(message.tag) } },
    subscription,
    {
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      subject: vapid.subject,
    },
  );
  const body = payload.body.buffer.slice(
    payload.body.byteOffset,
    payload.body.byteOffset + payload.body.byteLength,
  ) as ArrayBuffer;
  return fetch(row.endpoint, { ...payload, body });
}

async function getFirebaseAccessToken() {
  if (firebaseAccessToken && firebaseAccessToken.expiresAt > Date.now() + 60_000) {
    return firebaseAccessToken.value;
  }
  const credentials = getFirebaseMessagingCredentials();
  if (!credentials.clientEmail || !credentials.privateKey) {
    throw new Error("Firebase messaging service account is unavailable.");
  }
  const now = Math.floor(Date.now() / 1000);
  const key = await importPKCS8(credentials.privateKey, "RS256");
  const assertion = await new SignJWT({
    scope: "https://www.googleapis.com/auth/firebase.messaging",
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(credentials.clientEmail)
    .setSubject(credentials.clientEmail)
    .setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) {
    throw new Error(`Firebase OAuth returned ${response.status}.`);
  }
  const result = (await response.json()) as {
    access_token: string;
    expires_in?: number;
  };
  firebaseAccessToken = {
    value: result.access_token,
    expiresAt: Date.now() + Math.max(300, result.expires_in ?? 3600) * 1000,
  };
  return firebaseAccessToken.value;
}

async function sendNativePush(row: NativePushRow, message: PushMessage) {
  const credentials = getFirebaseMessagingCredentials();
  if (!credentials.projectId) {
    throw new Error("Firebase project ID is unavailable.");
  }
  const accessToken = await getFirebaseAccessToken();
  return fetch(
    `https://fcm.googleapis.com/v1/projects/${credentials.projectId}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token: row.token,
          notification: { title: message.title, body: message.body },
          data: {
            tag: message.tag,
            url: message.url ?? "/",
          },
          android: {
            priority: "high",
            notification: { sound: "default", tag: message.tag },
          },
        },
      }),
    },
  );
}

export async function sendPushToUser(
  db: D1Database,
  userId: string,
  message: PushMessage,
  eventKey = `${message.tag}:${Date.now()}`,
) {
  const subscriptions = rows(
    await db
      .prepare("SELECT * FROM push_subscriptions WHERE user_id = ?")
      .bind(userId)
      .all<PushRow>(),
  );
  let sent = 0;
  for (const subscription of subscriptions) {
    const inserted = await db
      .prepare(
        "INSERT OR IGNORE INTO notification_deliveries (id, subscription_id, event_key, sent_at) VALUES (?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        subscription.id,
        eventKey,
        new Date().toISOString(),
      )
      .run();
    if (!inserted.meta.changes) continue;
    try {
      const response = await sendSubscription(subscription, message);
      if (response.ok) {
        sent += 1;
      } else if (response.status === 404 || response.status === 410) {
        await db.batch([
          db
            .prepare("DELETE FROM notification_deliveries WHERE subscription_id = ?")
            .bind(subscription.id),
          db
            .prepare("DELETE FROM push_subscriptions WHERE id = ?")
            .bind(subscription.id),
        ]);
      } else {
        throw new Error(`Push endpoint returned ${response.status}.`);
      }
    } catch (error) {
      await db
        .prepare(
          "DELETE FROM notification_deliveries WHERE subscription_id = ? AND event_key = ?",
        )
        .bind(subscription.id, eventKey)
        .run();
      console.error(error instanceof Error ? error.message : "Push failed");
    }
  }
  const nativeTokens = rows(
    await db
      .prepare("SELECT * FROM native_push_tokens WHERE user_id = ?")
      .bind(userId)
      .all<NativePushRow>(),
  );
  for (const token of nativeTokens) {
    const inserted = await db
      .prepare(
        "INSERT OR IGNORE INTO native_notification_deliveries (id, token_id, event_key, sent_at) VALUES (?, ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), token.id, eventKey, new Date().toISOString())
      .run();
    if (!inserted.meta.changes) continue;
    try {
      const response = await sendNativePush(token, message);
      if (response.ok) {
        sent += 1;
      } else if (response.status === 400 || response.status === 404) {
        await db.batch([
          db
            .prepare(
              "DELETE FROM native_notification_deliveries WHERE token_id = ?",
            )
            .bind(token.id),
          db
            .prepare("DELETE FROM native_push_tokens WHERE id = ?")
            .bind(token.id),
        ]);
      } else {
        throw new Error(`FCM returned ${response.status}.`);
      }
    } catch (error) {
      await db
        .prepare(
          "DELETE FROM native_notification_deliveries WHERE token_id = ? AND event_key = ?",
        )
        .bind(token.id, eventKey)
        .run();
      console.error(error instanceof Error ? error.message : "FCM push failed");
    }
  }
  return sent;
}

function isDue(target: Date | null, now: number) {
  if (!target) return false;
  const delta = now - target.getTime();
  return delta >= 0 && delta <= 10 * 60_000;
}

async function friendIds(db: D1Database, userId: string) {
  return rows(
    await db
    .prepare(
      `SELECT CASE WHEN c.user_low_id = ? THEN c.user_high_id ELSE c.user_low_id END AS friend_id
       FROM connections c WHERE c.status = 'active' AND (c.user_low_id = ? OR c.user_high_id = ?)`,
    )
    .bind(userId, userId, userId)
    .all<{ friend_id: string }>(),
  ).map((row) => row.friend_id);
}

async function flightsFor(db: D1Database, userId: string) {
  // 지난 비행까지 세면 기록이 100편을 넘는 순간 앞으로의 비행이 잘려 알림이 끊긴다. 최근 것부터만 본다.
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  return rows(
    await db
      .prepare(
        `SELECT id, type, start_at, end_at, event_tz, flight_no, dep_airport, arr_airport
         FROM duties WHERE user_id = ? AND type = 'flight' AND deleted_at IS NULL
         AND start_at >= ? ORDER BY start_at LIMIT 100`,
      )
      .bind(userId, since)
      .all<DutyRow>(),
  );
}

export async function dispatchDueForUser(db: D1Database, userId: string) {
  const preferences = await db
    .prepare("SELECT * FROM notification_preferences WHERE user_id = ?")
    .bind(userId)
    .first<Record<string, unknown>>();
  if (!preferences || !toBool(preferences.all_enabled)) return 0;
  const hideDetails = toBool(preferences.hide_details);
  const now = Date.now();
  let sent = 0;
  if (toBool(preferences.own_flight_pre)) {
    for (const duty of await flightsFor(db, userId)) {
      const start = airportLocalDateTimeToDate(
        duty.start_at,
        duty.dep_airport,
        duty.event_tz,
      );
      const target = start ? new Date(start.getTime() - 3 * 60 * 60_000) : null;
      if (!isDue(target, now)) continue;
      sent += await sendPushToUser(
        db,
        userId,
        {
          title: "내 비행 3시간 전",
          body: hideDetails
            ? "새 알림이 있어요"
            : `${duty.flight_no ?? "비행"} · ${duty.dep_airport ?? "출발"} → ${duty.arr_airport ?? "도착"}`,
          tag: `own-flight-pre-${duty.id}`,
          url: "/",
        },
        `own-flight-pre:${duty.id}`,
      );
    }
  }
  const peerIds = await friendIds(db, userId);
  for (const peerId of peerIds) {
    for (const duty of await flightsFor(db, peerId)) {
      if (toBool(preferences.partner_flight_pre)) {
        const start = airportLocalDateTimeToDate(
          duty.start_at,
          duty.dep_airport,
          duty.event_tz,
        );
        const target = start ? new Date(start.getTime() - 3 * 60 * 60_000) : null;
        if (isDue(target, now))
          sent += await sendPushToUser(
            db,
            userId,
            {
              title: "친구 비행 3시간 전",
              body: hideDetails
                ? "새 알림이 있어요"
                : `${duty.dep_airport ?? "출발"} → ${duty.arr_airport ?? "도착"}`,
              tag: `partner-flight-pre-${duty.id}`,
              url: "/",
            },
            `partner-flight-pre:${duty.id}`,
          );
      }
      if (toBool(preferences.partner_flight_post)) {
        const end = airportLocalDateTimeToDate(
          duty.end_at,
          duty.arr_airport,
          duty.event_tz,
        );
        if (isDue(end, now))
          sent += await sendPushToUser(
            db,
            userId,
            {
              title: "친구 비행 종료 예정",
              body: hideDetails
                ? "새 알림이 있어요"
                : `${duty.arr_airport ?? "도착지"} 도착 예정 시각이에요`,
              tag: `partner-flight-post-${duty.id}`,
              url: "/",
            },
            `partner-flight-post:${duty.id}`,
          );
      }
    }
    if (toBool(preferences.shared_off_d1)) {
      const nowDate = new Date(now);
      const seoulParts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(nowDate);
      const values = Object.fromEntries(
        seoulParts.map((part) => [part.type, part.value]),
      );
      const today = `${values.year}-${values.month}-${values.day}`;
      const target = airportLocalDateTimeToDate(
        `${today}T09:00`,
        null,
        "Asia/Seoul",
      );
      if (isDue(target, now)) {
        const tomorrowDate = new Date(`${today}T12:00:00Z`);
        tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
        const tomorrow = tomorrowDate.toISOString().slice(0, 10);
        const shared = await db
          .prepare(
            `SELECT
              EXISTS(SELECT 1 FROM duties WHERE user_id = ? AND type IN ('off','leave') AND deleted_at IS NULL
                AND start_date <= ? AND COALESCE(end_date, start_date) >= ?) AS mine,
              EXISTS(SELECT 1 FROM duties WHERE user_id = ? AND type IN ('off','leave') AND deleted_at IS NULL
                AND start_date <= ? AND COALESCE(end_date, start_date) >= ?) AS peer`,
          )
          .bind(userId, tomorrow, tomorrow, peerId, tomorrow, tomorrow)
          .first<{ mine: number; peer: number }>();
        if (shared?.mine && shared.peer)
          sent += await sendPushToUser(
            db,
            userId,
            {
              title: "내일은 같은 날짜 휴무",
              body: hideDetails ? "새 알림이 있어요" : "친구와 함께 쉬는 날이에요 ♥",
              tag: `shared-off-${tomorrow}`,
              url: "/",
            },
            `shared-off:${tomorrow}`,
          );
      }
    }
  }
  return sent;
}

export async function notifyPartnerRosterChanged(
  db: D1Database,
  actorUserId: string,
) {
  let sent = 0;
  for (const friendId of await friendIds(db, actorUserId)) {
    const preferences = await db
      .prepare(
        "SELECT all_enabled, roster_changed, hide_details FROM notification_preferences WHERE user_id = ?",
      )
      .bind(friendId)
      .first<Record<string, unknown>>();
    if (
      !preferences ||
      !toBool(preferences.all_enabled) ||
      !toBool(preferences.roster_changed)
    )
      continue;
    sent += await sendPushToUser(
      db,
      friendId,
      {
        title: "친구 일정이 변경됐어요",
        body: toBool(preferences.hide_details)
          ? "새 알림이 있어요"
          : "Roloo에서 새로운 공유 일정을 확인해보세요.",
        tag: `roster-changed-${actorUserId}`,
        url: "/",
      },
      `roster-changed:${actorUserId}:${Math.floor(Date.now() / 60_000)}`,
    );
  }
  return sent;
}

export async function dispatchAllDue(db: D1Database) {
  const users = rows(
    await db
      .prepare(
        "SELECT user_id FROM push_subscriptions UNION SELECT user_id FROM native_push_tokens",
      )
      .all<{ user_id: string }>(),
  );
  let sent = 0;
  for (const user of users) {
    // 한 사람에서 실패해도 나머지 사람의 알림은 보낸다
    try {
      sent += await dispatchDueForUser(db, user.user_id);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "push dispatch failed");
    }
  }
  await db
    .prepare("DELETE FROM notification_deliveries WHERE sent_at < ?")
    .bind(new Date(Date.now() - 45 * 86400000).toISOString())
    .run();
  return sent;
}
