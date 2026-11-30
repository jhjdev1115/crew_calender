"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { User } from "firebase/auth";
import { App } from "@capacitor/app";
import {
  deleteUser,
  onAuthStateChanged,
} from "firebase/auth";
import { airportLocalDateTimeToDate } from "./airport-timezones";
import { cities, cityByCode, continents, type Continent } from "./cities";
import { lang, locale, setLang, t } from "./i18n";
import { firebaseAuth } from "./firebase-client";
import {
  loadProPackages,
  purchasePro,
  purchasesAvailable,
  restorePro,
  type ProPackage,
} from "./native-purchases";
import {
  isNativeApp,
  reauthenticate,
  signInWithApple,
  signInWithEmail,
  signInWithGoogle,
  signOutEverywhere,
} from "./native-auth";
import {
  getNativePushPermission,
  installNativeNotificationNavigation,
  nativePushUnavailable,
  registerNativePush,
} from "./native-push";
import type {
  LocalRosterAnalysis,
  LocalRosterItem,
} from "./roster-token-parser";

type Screen =
  | "onboarding"
  | "role"
  | "profile"
  | "home"
  | "community"
  | "city"
  | "calendar"
  | "logbook"
  | "duty"
  | "quick"
  | "roster"
  | "link"
  | "notifications"
  | "pro"
  | "blocked"
  | "timezone"
  | "accessibility"
  | "terms"
  | "privacy"
  | "help"
  | "about"
  | "settings"
  | "delete";
type Role = "crew" | "partner";
type DutyType =
  | "flight"
  | "standby"
  | "off"
  | "layover"
  | "training"
  | "leave"
  | "custom";
type Profile = {
  user_id: string;
  email: string;
  display_name: string;
  role: Role | null;
  airline: string | null;
  base_airport: string | null;
  schedule_tz: string;
  deletion_requested_at: string | null;
  verified?: boolean;
};
type Duty = {
  id: string;
  user_id?: string;
  type: DutyType;
  start_date: string | null;
  end_date: string | null;
  start_at: string | null;
  end_at: string | null;
  event_tz?: string | null;
  flight_no?: string | null;
  dep_airport?: string | null;
  arr_airport?: string | null;
  aircraft?: string | null;
  layover_city?: string | null;
  hotel_name?: string | null;
  note?: string | null;
  title?: string | null;
  source?: "mine" | "partner";
};
type NotificationState = {
  all: boolean;
  mine: boolean;
  partnerPre: boolean;
  partnerPost: boolean;
  roster: boolean;
  shared: boolean;
  private: boolean;
  notificationTz: string;
};
type SubscriptionSummary = {
  subscription: Subscription;
  freeRosterImportsLeft: number;
};
type Subscription = {
  plan: "free" | "pro";
  status: "active" | "trialing" | "canceled" | "expired";
  provider: string | null;
  productId: string | null;
  currentPeriodEnd: string | null;
};
const freeFriendLimit = 5;
type PartnerState = {
  invite: { code_hint?: string; expires_at?: string } | null;
  friends: FriendProfile[];
  friendDuties: Duty[];
};
type FriendProfile = {
  connection_id: string;
  user_id: string;
  display_name: string;
  role: Role | null;
  airline: string | null;
  base_airport: string | null;
  schedule_tz: string;
  linked_at: string;
};
type BlockedUser = {
  user_id: string;
  display_name: string;
  airline: string | null;
  base_airport: string | null;
  created_at: string;
};
type DisplayPreferences = {
  textSize: "normal" | "large";
  highContrast: boolean;
  reduceMotion: boolean;
};
const defaultDisplayPreferences: DisplayPreferences = {
  textSize: "normal",
  highContrast: false,
  reduceMotion: false,
};
type DutyPayload = {
  type: DutyType;
  startDate?: string;
  endDate?: string;
  startAt?: string;
  endAt?: string;
  eventTz?: string;
  flightNo?: string;
  depAirport?: string;
  arrAirport?: string;
  aircraft?: string;
  layoverCity?: string;
  hotelName?: string;
  note?: string;
  title?: string;
};
type RosterItem = DutyPayload & {
  id: string;
  sourceCode: string;
  confidence: number;
};
type RosterAnalysis = LocalRosterAnalysis;

const dutyLabels: Record<DutyType, string> = {
  flight: t("비행"),
  standby: t("대기"),
  off: t("휴무"),
  layover: t("체류"),
  training: t("교육"),
  leave: t("연차"),
  custom: t("기타"),
};
const defaultNotifications: NotificationState = {
  all: true,
  mine: true,
  partnerPre: true,
  partnerPost: true,
  roster: true,
  shared: true,
  private: true,
  notificationTz: "auto",
};

class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = await firebaseAuth.currentUser?.getIdToken();
  const response = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok)
    throw new ApiRequestError(
      // 서버 오류 문구는 한국어로 온다. 사전에 있으면 옮긴다.
      t(data.error || "요청을 처리하지 못했어요."),
      response.status,
    );
  return data;
}

function dateKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function todayKey() {
  return dateKey(new Date());
}
function monthKey(date = new Date()) {
  return dateKey(date).slice(0, 7);
}
function formatMonth(value: string) {
  const [y, m] = value.split("-").map(Number);
  return t("{0}년 {1}월", y, m);
}
function formatKoreanDate(value: string) {
  const d = new Date(`${value}T12:00:00`);
  return t("{0}월 {1}일 {2}요일", d.getMonth() + 1, d.getDate(), [t("일"), t("월"), t("화"), t("수"), t("목"), t("금"), t("토")][d.getDay()]);
}
function dutyStart(duty: Duty) {
  return duty.start_date ?? duty.start_at?.slice(0, 10) ?? "";
}
function dutyEnd(duty: Duty) {
  return duty.end_date ?? duty.end_at?.slice(0, 10) ?? dutyStart(duty);
}
function formatDutyRange(duty: Duty) {
  const start = duty.start_date ?? formatShortDateTime(duty.start_at);
  const end = duty.end_date ?? formatShortDateTime(duty.end_at);
  return end ? `${start} - ${end}` : start;
}
function dutiesOnDate(duties: Duty[], date: string) {
  return duties.filter(
    (duty) => dutyStart(duty) <= date && dutyEnd(duty) >= date,
  );
}
function dutyLabel(duty: Duty) {
  if (duty.type === "flight")
    return t("비행{0} {1} → {2}", duty.flight_no ? ` ${duty.flight_no}` : "", duty.dep_airport ?? t("출발"), duty.arr_airport ?? t("도착"));
  if (duty.type === "layover") return t("체류 {0}", duty.layover_city ?? "").trim();
  return typeLabel(duty);
}
// 직접 입력한 일정은 사용자가 적은 이름으로 보여준다
function typeLabel(duty: Duty) {
  return (duty.type === "custom" && duty.title) || dutyLabels[duty.type];
}
function cellLabel(duty: Duty) {
  if (duty.type === "flight") return duty.arr_airport ?? dutyLabels.flight;
  if (duty.type === "layover") return duty.layover_city ?? dutyLabels.layover;
  return typeLabel(duty);
}
function isOffDay(list: Duty[]) {
  return list.some((duty) => duty.type === "off" || duty.type === "leave");
}
function flightDurationMinutes(duty: Duty) {
  const start = airportLocalDateTimeToDate(
    duty.start_at,
    duty.dep_airport,
    duty.event_tz,
  )?.getTime();
  const end = airportLocalDateTimeToDate(
    duty.end_at,
    duty.arr_airport,
    duty.event_tz,
  )?.getTime();
  if (start === undefined || end === undefined || end <= start) return 0;
  return Math.round((end - start) / 60_000);
}
function formatFlightMinutes(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return t("{0}분", rest);
  return rest ? t("{0}시간 {1}분", hours, rest) : t("{0}시간", hours);
}
function formatShortDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.replace("T", " ");
  return t("{0}월 {1}일 {2} {3}:{4}", date.getMonth() + 1, date.getDate(), date.getHours() < 12 ? t("오전") : t("오후"), date.getHours() % 12 || 12, String(date.getMinutes()).padStart(2, "0"));
}
function formatKoreanTime(
  value: string | null,
  airport: string | null | undefined,
  fallbackTimeZone?: string | null,
) {
  const date = airportLocalDateTimeToDate(value, airport, fallbackTimeZone);
  if (!date) return "";
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}
function formatKoreanFlightRange(duty: Duty) {
  const start = formatKoreanTime(
    duty.start_at,
    duty.dep_airport,
    duty.event_tz,
  );
  const end = formatKoreanTime(
    duty.end_at,
    duty.arr_airport,
    duty.event_tz,
  );
  if (!start) return "";
  return end ? `${start} → ${end}` : start;
}

function formatLocalFlightRange(duty: Duty) {
  const sameDate = duty.start_at?.slice(0, 10) === duty.end_at?.slice(0, 10);
  const start = sameDate
    ? duty.start_at?.slice(11, 16) ?? ""
    : duty.start_at?.replace("T", " ") ?? "";
  const end = sameDate
    ? duty.end_at?.slice(11, 16) ?? ""
    : duty.end_at?.replace("T", " ") ?? "";
  if (!start) return "";
  const departure = t("{0} 현지 {1}", duty.dep_airport ?? t("출발지"), start);
  return end
    ? t("{0} → {1} 현지 {2}", departure, duty.arr_airport ?? t("도착지"), end)
    : departure;
}

function Mark({
  children,
  tone = "blue",
}: {
  children: ReactNode;
  tone?: string;
}) {
  return <span className={`mark mark-${tone}`}>{children}</span>;
}
function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={`logo-lockup ${compact ? "compact" : ""}`}
      aria-label="Roloo"
    >
      <svg className="logo-mark" viewBox="0 0 120 120" aria-hidden="true">
        <rect
          x="0.5"
          y="0.5"
          width="119"
          height="119"
          rx="26.5"
          fill="#fff"
          stroke="#e1e9f4"
        />
        <g
          fill="#1294f6"
          transform="translate(61.5 58.5) rotate(45) scale(0.8) translate(-60 -61)"
        >
          <path d="M60 18C65 18 67 26 67 34V86C67 94 64 102 60 104C56 102 53 94 53 86V34C53 26 55 18 60 18Z" />
          <path d="M54 49L20 74C18 76 18 80 21 80L54 70Z" />
          <path d="M66 49L100 74C102 76 102 80 99 80L66 70Z" />
          <path d="M55 87L42 99C41 101 42 103 44 103L56 99Z" />
          <path d="M65 87L78 99C79 101 78 103 76 103L64 99Z" />
        </g>
      </svg>
      <strong>
        Rol<span>oo</span>
      </strong>
    </div>
  );
}
function TopBar({
  title,
  onBack,
  close = false,
}: {
  title: string;
  onBack: () => void;
  close?: boolean;
}) {
  return (
    <header className="topbar">
      <button
        className="icon-button"
        onClick={onBack}
        aria-label={close ? t("닫기") : t("뒤로 가기")}
      >
        {close ? "×" : "‹"}
      </button>
      <strong>{title}</strong>
      <span className="topbar-spacer" />
    </header>
  );
}
const navIcons = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  friends:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6.5 6.5 0 0 1 3.5 5.5",
  add: "M12 5v14M5 12h14",
  community: "M5 5h14v11h-8l-4 4v-4H5z",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.7a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.4-1a7 7 0 0 0 2 1.2l.4 2.7h4l.4-2.7a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z",
};
function NavIcon({ name }: { name: keyof typeof navIcons }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={navIcons[name]} />
    </svg>
  );
}
// 메인 친구는 localStorage에 저장 → useSyncExternalStore로 읽음 (다른 탭 변경도 반영)
const primaryFriendEvent = "crewsync-primary-friend-change";
function subscribePrimaryFriend(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(primaryFriendEvent, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(primaryFriendEvent, onChange);
  };
}
function savePrimaryFriend(key: string, friendId: string) {
  window.localStorage.setItem(key, friendId);
  window.dispatchEvent(new Event(primaryFriendEvent));
}

function AppHeader({ go }: { go: (screen: Screen) => void }) {
  return (
    <header className="app-header">
      <Logo compact />
      <button onClick={() => go("settings")} aria-label={t("설정")}>
        <NavIcon name="settings" />
      </button>
    </header>
  );
}
function BottomNav({
  active,
  go,
  role,
}: {
  active?: "home" | "calendar" | "community" | "link";
  go: (screen: Screen) => void;
  role: Role;
}) {
  const tab = (screen: Screen, icon: keyof typeof navIcons, label: string) => (
    <button
      className={active === screen ? "active" : ""}
      aria-current={active === screen ? "page" : undefined}
      onClick={() => go(screen)}
    >
      <NavIcon name={icon} />
      <small>{label}</small>
    </button>
  );
  return (
    <nav className="bottom-nav" aria-label={t("주요 메뉴")}>
      {tab("home", "home", t("홈"))}
      {tab("calendar", "calendar", t("캘린더"))}
      <button
        className="nav-add"
        onClick={() => go("duty")}
        aria-label={role === "crew" ? t("일정 추가") : t("내 휴무 추가")}
      >
        <NavIcon name="add" />
      </button>
      {tab("community", "community", t("후기"))}
      {tab("link", "friends", t("친구"))}
    </nav>
  );
}

// 서버는 언어를 몰라서, 문구는 브라우저에서 그리기 시작한 뒤에 넣는다
function LoadingScreen({ showText, retrying }: { showText: boolean; retrying: boolean }) {
  return (
    <main className="screen loading-screen">
      <Logo />
      <div className="loading-orbit" />
      <strong>
        {!showText
          ? ""
          : retrying
            ? t("연결이 불안정해요. 다시 시도하는 중…")
            : t("내 일정을 안전하게 불러오는 중")}
      </strong>
    </main>
  );
}

function Onboarding({
  onContinue,
  onTerms,
  onPrivacy,
  buttonLabel = t("Roloo 시작하기"),
}: {
  onContinue: () => void;
  onTerms?: () => void;
  onPrivacy?: () => void;
  buttonLabel?: string;
}) {
  return (
    <main className="screen onboarding-screen">
      <div className="onboarding-inner">
        <Logo />
        <div className="hero-copy">
          <h1>
            {t("서로의 일정을,")}
            <br />{t("더 쉽게")}
          </h1>
          <p>
            {t("승무원 스케줄을 안전하게 공유하고")}
            <br />
            {t("같은 날짜의 휴무를 한눈에 확인하세요")}
          </p>
        </div>
        <div className="sync-illustration" aria-hidden="true">
          <div className="mini-calendar crew-mini">
            <b>✈</b>
            <i />
            <i />
            <i className="picked" />
            <i />
            <i />
          </div>
          <span className="sync-line">••••</span>
          <div className="mini-calendar partner-mini">
            <i />
            <i className="heart">♥</i>
            <i />
            <i />
            <i className="heart">♥</i>
            <i />
          </div>
        </div>
      </div>
      <div className="auth-actions">
        <button className="button button-primary" onClick={onContinue}>
          {buttonLabel}
        </button>
        <p className="legal">
          {t("계속하면")} <button type="button" onClick={onTerms}>{t("이용약관")}</button> {t("및")}{" "}
          <button type="button" onClick={onPrivacy}>{t("개인정보처리방침")}</button>{t("에 동의하게 됩니다.")}
        </p>
      </div>
    </main>
  );
}

function authMessage(error: unknown) {
  const code =
    typeof error === "object" && error && "code" in error
      ? String(error.code)
      : "";
  if (code.includes("invalid-credential")) return t("이메일 또는 비밀번호를 확인해주세요.");
  if (code.includes("email-already-in-use")) return t("이미 가입된 이메일이에요.");
  if (code.includes("weak-password")) return t("비밀번호는 6자 이상으로 입력해주세요.");
  if (code.includes("invalid-email")) return t("이메일 형식을 확인해주세요.");
  if (code.includes("popup-closed")) return t("Google 로그인이 취소됐어요.");
  // Apple 로그인 창을 닫으면 AuthorizationError 1001이 온다
  if (code.includes("1001") || String(error).includes("1001")) return t("로그인이 취소됐어요.");
  if (code.includes("account-exists-with-different-credential"))
    return t("같은 이메일로 가입한 계정이 있어요. 처음 가입한 방법으로 로그인해주세요.");
  if (code.includes("too-many-requests")) return t("요청이 너무 많아요. 잠시 후 다시 시도해주세요.");
  return error instanceof Error ? error.message : t("로그인을 완료하지 못했어요.");
}

// \uF8FF 글리프는 Apple 기기에서만 로고로 보여서 SVG로 그린다
function AppleLogo() {
  return (
    <svg className="apple-logo" viewBox="0 0 814 1000" aria-hidden="true">
      <path fill="currentColor" d="M788 341c-6 4-108 62-108 190 0 148 130 200 134 202-1 3-21 72-69 142-43 62-88 124-156 124s-86-40-165-40c-77 0-104 41-166 41s-106-57-156-127C44 791 0 664 0 543 0 349 126 246 250 246c66 0 121 43 162 43 39 0 101-46 176-46 29 0 131 3 200 98zM555 159c31-37 53-88 53-139 0-7-1-14-2-20-51 2-111 34-147 76-28 32-55 83-55 135 0 8 1 15 2 18 3 1 9 1 14 1 46 0 103-31 135-71z"/>
    </svg>
  );
}

function LoginScreen({
  onTerms,
  onPrivacy,
}: {
  onTerms: () => void;
  onPrivacy: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const login = async (signIn: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      await signIn();
    } catch (error) {
      setMessage(authMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="screen onboarding-screen login-screen">
      <div className="onboarding-inner">
        <Logo />
        <div className="hero-copy login-copy">
          <h1>{t("서로의 일정을,")}<br />{t("더 쉽게")}</h1>
          <p>{t("안전하게 로그인하고 Roloo를 시작하세요")}</p>
        </div>
      </div>
      <div className="auth-actions firebase-auth-actions">
        <button className="button button-apple" disabled={busy} onClick={() => login(signInWithApple)}>
          <AppleLogo />{t("Apple로 계속하기")}
        </button>
        <button className="button button-google" disabled={busy} onClick={() => login(signInWithGoogle)}>
          <span className="google-g">G</span>{t("Google로 계속하기")}
        </button>
        {emailOpen ? (
          <form
            className="email-auth-card"
            onSubmit={(event) => {
              event.preventDefault();
              void login(() => signInWithEmail(email.trim(), password));
            }}
          >
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t("이메일")}
              aria-label={t("이메일")}
            />
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t("비밀번호")}
              aria-label={t("비밀번호")}
            />
            <button className="button button-primary" disabled={busy || !email.trim() || !password}>
              {t("로그인")}
            </button>
          </form>
        ) : (
          <div className="email-auth-links">
            <button type="button" onClick={() => setEmailOpen(true)}>{t("이메일로 로그인")}</button>
          </div>
        )}
        {message && <p className="auth-message" role="status">{message}</p>}
        <p className="legal">
          {t("계속하면")} <button type="button" onClick={onTerms}>{t("이용약관")}</button> {t("및")}{" "}
          <button type="button" onClick={onPrivacy}>{t("개인정보처리방침")}</button>{t("에 동의하게 됩니다.")}
        </p>
      </div>
    </main>
  );
}

function RoleSelection({
  role,
  setRole,
  next,
  back,
}: {
  role: Role;
  setRole: (r: Role) => void;
  next: () => void;
  back: () => void;
}) {
  return (
    <main className="screen form-screen">
      <TopBar title="" onBack={back} />
      <section className="screen-body role-body">
        <div className="page-intro">
          <h1>{t("어떻게 사용하시나요?")}</h1>
          <p>{t("역할에 따라 필요한 기능만 보여드릴게요")}</p>
        </div>
        {(["crew", "partner"] as Role[]).map((item) => (
          <button
            key={item}
            className={`role-card ${role === item ? "selected" : ""}`}
            onClick={() => setRole(item)}
          >
            <span className="role-copy">
              <strong>{item === "crew" ? t("승무원") : friendWord}</strong>
              <span>
                {item === "crew" ? (
                  <>
                    {t("내 로스터를 등록하고")}
                    <br />
                    {t("친구들과 안전하게 공유해요")}
                  </>
                ) : (
                  <>
                    {t("상대의 공유 일정과")}
                    <br />
                    {t("같은 날짜 휴무를 확인해요")}
                  </>
                )}
              </span>
              <span className="role-tags">
                <em>{item === "crew" ? t("전체 일정 관리") : t("공유 일정 보기")}</em>
                <em>{item === "crew" ? t("초대 코드 생성") : t("내 휴무 등록")}</em>
              </span>
            </span>
            {role === item && <span className="check-badge">✓</span>}
          </button>
        ))}
        <p className="info-line">
          {t("ⓘ 승무원을 잘못 골랐다면 인증 화면에서 다시 고를 수 있어요")}
        </p>
      </section>
      <div className="sticky-action">
        <button className="button button-primary" onClick={next}>
          {t("다음")}
        </button>
      </div>
    </main>
  );
}

function ProfileSetup({
  role,
  initialName,
  needsCode,
  next,
  back,
}: {
  role: Role;
  initialName: string;
  needsCode: boolean;
  next: (name: string, timezone: string, code: string) => Promise<void>;
  back: () => void;
}) {
  const [name, setName] = useState(
    // 구글 이름이 20자를 넘으면 서버가 거절한다
    (initialName || (role === "crew" ? t("지원") : t("민수"))).slice(0, 20),
  );
  const [saving, setSaving] = useState(false);
  const [code, setCode] = useState("");
  const timezone = role === "crew" ? "Asia/Qatar" : "Asia/Seoul";
  const submit = async () => {
    setSaving(true);
    try {
      await next(name, timezone, needsCode ? code : "");
    } finally {
      setSaving(false);
    }
  };
  return (
    <main className="screen form-screen">
      <TopBar title={t("프로필 설정")} onBack={back} />
      <section className="screen-body profile-body">
        <div className="page-intro">
          <h1>{t("기본 정보를 알려주세요")}</h1>
          <p>{t("일정과 알림을 정확하게 보여드릴게요")}</p>
        </div>
        <div className="profile-picker">
          <div className="avatar avatar-large">{name.slice(0, 1)}</div>
          <span>{t("내 프로필")}</span>
        </div>
        <label className="field-label">
          {t("표시 이름")}
          <input
            value={name}
            maxLength={20}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {needsCode && (
          <label className="field-label">
            {t("승무원 초대 코드")}
            <input
              value={code}
              maxLength={9}
              autoCapitalize="characters"
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder={t("승무원 친구에게 받은 코드 8자리")}
            />
          </label>
        )}
        {role === "crew" && (
          <>
            <label className="field-label">
              {t("항공사")}
              <input value="Qatar Airways · QR" readOnly />
            </label>
            <label className="field-label">
              {t("베이스 공항")}
              <input value="Doha · DOH" readOnly />
            </label>
          </>
        )}
        <label className="field-label">
          {t("일정 기준 시간대")}
          <button className="select-field">
            {timezone} · {role === "crew" ? "UTC+3" : "UTC+9"}
            <span>›</span>
          </button>
        </label>
        <div className="info-box">
          {t("ⓘ 시간대는 비행 시각과 같은 날짜 휴무를 계산할 때 사용해요")}
        </div>
      </section>
      <div className="sticky-action">
        <button
          className="button button-primary"
          disabled={!name.trim() || saving || (needsCode && !code.trim())}
          onClick={submit}
        >
          {saving ? t("저장 중…") : t("시작하기")}
        </button>
      </div>
    </main>
  );
}

// 날짜만 보면 오늘 새벽에 끝난 비행이 하루 종일 "다음 출근"으로 남는다. 시각이 있으면 실제 종료 시각으로 본다.
function hasEnded(duty: Duty) {
  const end = airportLocalDateTimeToDate(duty.end_at, duty.arr_airport, duty.event_tz);
  return end ? end.getTime() <= Date.now() : dutyEnd(duty) < todayKey();
}

function NextDutyHome({
  role,
  duties,
  partner,
  loading,
  go,
  selectDate,
  primaryFriendId,
}: {
  role: Role;
  duties: Duty[];
  partner: PartnerState;
  loading: boolean;
  go: (s: Screen) => void;
  selectDate: (d: string) => void;
  primaryFriendId: string | null;
}) {
  const today = todayKey();
  const friend =
    partner.friends.find((item) => item.user_id === primaryFriendId) ??
    partner.friends[0] ??
    null;
  const friendDuties = friend
    ? partner.friendDuties.filter((duty) => duty.user_id === friend.user_id)
    : [];
  // 월말에는 다음 출근이 다음 달에 있다. 캘린더는 한 달씩만 불러오므로 홈에서 다음 달을 따로 가져온다.
  const [ahead, setAhead] = useState<{ mine: Duty[]; friends: Duty[] }>({ mine: [], friends: [] });
  useEffect(() => {
    let mounted = true;
    const now = new Date();
    const nextMonth = monthKey(new Date(now.getFullYear(), now.getMonth() + 1, 1));
    Promise.all([
      requestJson<{ duties: Duty[] }>(`/api/duties?month=${nextMonth}`),
      requestJson<PartnerState>(`/api/invites?month=${nextMonth}`),
    ])
      .then(([mine, friends]) => {
        if (mounted) setAhead({ mine: mine.duties, friends: friends.friendDuties ?? [] });
      })
      // 실패하면 이번 달 일정만으로 보여준다
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, []);
  // 달을 넘기는 일정은 두 달 모두에 들어 있어서 id로 한 번만 센다
  const withAhead = (list: Duty[], extra: Duty[]) => [
    ...new Map([...list, ...extra].map((duty) => [duty.id, duty])).values(),
  ];
  // 파트너에게는 친구(승무원)의 출근이 주 내용
  const upcoming = (
    role === "crew"
      ? withAhead(duties, ahead.mine)
      : withAhead(
          friendDuties,
          ahead.friends.filter((duty) => duty.user_id === friend?.user_id),
        )
  )
    // 직접 입력한 일정은 출근이 아닐 수 있어서 뺀다
    .filter((duty) => !isOffDay([duty]) && duty.type !== "custom" && !hasEnded(duty))
    .sort((a, b) =>
      (a.start_at ?? a.start_date ?? "").localeCompare(
        b.start_at ?? b.start_date ?? "",
      ),
    );
  const next = upcoming[0];
  const daysLeft = next
    ? Math.max(
        0,
        Math.round((Date.parse(dutyStart(next)) - Date.parse(today)) / 86400000),
      )
    : 0;
  // 여러 날짜에 걸친 연차도 하루씩 따져야 겹치는 날을 놓치지 않는다
  const [todayYear, todayMonth] = today.split("-").map(Number);
  const nextShared = Array.from(
    { length: new Date(todayYear, todayMonth, 0).getDate() },
    (_, index) => `${today.slice(0, 8)}${String(index + 1).padStart(2, "0")}`,
  ).find(
    (date) =>
      date >= today &&
      isOffDay(dutiesOnDate(duties, date)) &&
      isOffDay(dutiesOnDate(friendDuties, date)),
  );
  const time = (duty: Duty) =>
    duty.type === "flight" ? formatLocalFlightRange(duty) : formatDutyRange(duty);
  return (
    <main className="screen calendar-screen">
      <section className="calendar-content">
        <AppHeader go={go} />
        <button
          className="next-duty"
          disabled={!next}
          onClick={() => {
            if (!next) return;
            selectDate(dutyStart(next));
            go("calendar");
          }}
        >
          <span>
            {role === "partner" && friend
              ? t("{0}님의 다음 출근", friend.display_name)
              : t("다음 출근")}
          </span>
          {next ? (
            <>
              <strong>
                {daysLeft === 0 ? t("오늘") : daysLeft === 1 ? t("내일") : t("D-{0}", daysLeft)}
              </strong>
              <b>{dutyLabel(next)}</b>
              <small>{formatKoreanDate(dutyStart(next))}</small>
              <small>{time(next)}</small>
              {next.type === "flight" && formatKoreanFlightRange(next) && (
                <small>{t("한국 시간 · {0}", formatKoreanFlightRange(next))}</small>
              )}
            </>
          ) : (
            <small>
              {loading
                ? t("일정을 동기화하는 중이에요")
                : t("이번 달 남은 출근 일정이 없어요.")}
            </small>
          )}
        </button>
        {upcoming.length > 1 && (
          <section className="agenda" aria-label={t("그다음 일정")}>
            <h2>{t("그다음 일정")}</h2>
            <ul>
              {upcoming.slice(1, 4).map((duty) => (
                <li className="agenda-row" key={duty.id}>
                  <i className="duty-dot" />
                  <span>
                    <strong>{dutyLabel(duty)}</strong>
                    <small>
                      {formatKoreanDate(dutyStart(duty))} · {time(duty)}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {friend && (
          <button className="flight-line" onClick={() => go("link")}>
            <span>{t("{0}님과 다음 같이 쉬는 날", friend.display_name)}</span>
            <b>{nextShared ? formatKoreanDate(nextShared) : t("이번 달 없음")}</b>
          </button>
        )}
        <button className="flight-line" onClick={() => go("duty")}>
          <span>{role === "crew" ? t("비행·일정 직접 등록") : t("내 휴무 등록")}</span>
          <b>›</b>
        </button>
        {role === "crew" && (
          <button className="flight-line" onClick={() => go("roster")}>
            <span>{t("로스터 PDF로 한 번에 등록")}</span>
            <b>›</b>
          </button>
        )}
      </section>
      <BottomNav active="home" go={go} role={role} />
    </main>
  );
}

type CitySummary = { airport: string; count: number; average: number };
type Review = {
  id: string;
  rating: number;
  body: string;
  createdAt: string;
  mine: boolean;
};
const fetchReviews = (code: string) =>
  requestJson<{ reviews: Review[]; canWrite: boolean }>(
    `/api/reviews?airport=${code}`,
  );
const stars = (rating: number) => "★".repeat(rating) + "☆".repeat(5 - rating);

// "친구"는 메뉴 이름으로는 Friends, 한 사람을 가리킬 때는 Friend
const friendWord = lang === "en" ? "Friend" : "친구";
const openBeforeVerified = new Set<Screen>([
  "onboarding",
  "role",
  "profile",
  "settings",
  "accessibility",
  "delete",
  "terms",
  "privacy",
  "help",
  "about",
]);
type Logbook = { duties: Duty[]; locked: boolean; now: number };
function logbookStats(data: Logbook, base: string | null) {
  // 로스터에는 앞으로의 비행도 있어서, 이미 끝난 것만 기록으로 센다
  const done = (duty: Duty) => {
    const end =
      airportLocalDateTimeToDate(
        duty.end_at ?? duty.start_at,
        duty.arr_airport,
        duty.event_tz,
      )?.getTime() ?? Date.parse(duty.start_date ?? "");
    return end <= data.now;
  };
  const flights = data.duties.filter(
    (duty) => duty.type === "flight" && duty.start_at && done(duty),
  );
  const monthly = Array<number>(12).fill(0);
  const visits = new Map<string, number>();
  const months = new Map<string, { flights: Duty[]; minutes: number }>();
  let minutes = 0;
  for (const flight of flights) {
    const spent = flightDurationMinutes(flight);
    const key = flight.start_at!.slice(0, 7);
    minutes += spent;
    monthly[Number(key.slice(5)) - 1] += spent;
    const group = months.get(key) ?? { flights: [], minutes: 0 };
    group.flights.push(flight);
    group.minutes += spent;
    months.set(key, group);
    const code = flight.arr_airport;
    if (code && code !== base) visits.set(code, (visits.get(code) ?? 0) + 1);
  }
  const layoverDays = data.duties
    .filter((duty) => duty.type === "layover" && done(duty))
    .reduce((sum, duty) => {
      const start = duty.start_date ?? duty.start_at?.slice(0, 10) ?? "";
      const end = duty.end_date ?? duty.end_at?.slice(0, 10) ?? start;
      const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
      return sum + Math.max(1, days || 0);
    }, 0);
  return {
    minutes,
    legs: flights.length,
    monthly,
    months: [...months],
    layoverDays,
    cities: visits.size,
    countries: new Set(
      [...visits.keys()].map((code) => cityByCode.get(code)?.country ?? code),
    ).size,
    top: [...visits].sort((a, b) => b[1] - a[1]).slice(0, 3),
  };
}
const cityName = (code?: string | null) =>
  code ? t(cityByCode.get(code)?.city ?? code) : "–";

function FlightLog({
  baseAirport,
  go,
  back,
  notify,
}: {
  baseAirport: string | null;
  go: (s: Screen) => void;
  back: () => void;
  notify: (message: string) => void;
}) {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [tab, setTab] = useState<"stats" | "log">("stats");
  const [data, setData] = useState<Logbook | null>(null);
  useEffect(() => {
    let mounted = true;
    requestJson<Omit<Logbook, "now">>(`/api/logbook?year=${year}`)
      .then((result) => {
        if (mounted) setData({ ...result, now: Date.now() });
      })
      .catch(() => {
        if (mounted) notify(t("비행 기록을 불러오지 못했어요."));
      });
    return () => {
      mounted = false;
    };
  }, [year, notify]);
  const stats = useMemo(
    () => (data ? logbookStats(data, baseAirport) : null),
    [data, baseAirport],
  );
  const locked = data?.locked ?? false;
  const peak = Math.max(1, ...(stats?.monthly ?? []));
  const lock = (title: string) => (
    <div className="log-lock">
      <strong>{title}</strong>
      <p>{t("쌓아둔 기록 전체와 통계를 볼 수 있어요.")}</p>
      <button className="button button-primary" onClick={() => go("pro")}>
        {t("Pro 시작하기")}
      </button>
    </div>
  );
  return (
    <main className="screen form-screen">
      <TopBar title={t("비행 기록")} onBack={back} />
      <section className="screen-body review-body">
        {!locked && (
          <div className="month-toolbar">
            <button aria-label={t("이전 해")} onClick={() => setYear(year - 1)}>
              ‹
            </button>
            <h2>{t("{0}년", year)}</h2>
            <button
              aria-label={t("다음 해")}
              disabled={year >= thisYear}
              onClick={() => setYear(year + 1)}
            >
              ›
            </button>
          </div>
        )}
        <div className="continent-tabs" role="tablist">
          {(["stats", "log"] as const).map((item) => (
            <button
              key={item}
              role="tab"
              aria-selected={tab === item}
              className={tab === item ? "active" : ""}
              onClick={() => setTab(item)}
            >
              {item === "stats" ? t("통계") : t("로그북")}
            </button>
          ))}
        </div>
        {!stats ? (
          <p className="agenda-empty">{t("비행 기록을 불러오는 중이에요")}</p>
        ) : tab === "stats" ? (
          locked ? (
            lock(t("비행 통계는 Pro에서"))
          ) : (
            <>
              <div className="next-duty log-total">
                <span>{t("{0}년 총 비행시간", year)}</span>
                <strong>{formatFlightMinutes(stats.minutes)}</strong>
                <div className="log-bars" aria-hidden="true">
                  {stats.monthly.map((value, index) => (
                    <i key={index} style={{ height: `${(value / peak) * 100}%` }} />
                  ))}
                </div>
                <small>
                  <span>{t("1월")}</span>
                  <span>{t("6월")}</span>
                  <span>{t("12월")}</span>
                </small>
              </div>
              <dl className="log-grid">
                {[
                  [t("비행 구간"), stats.legs],
                  [t("방문 도시"), stats.cities],
                  [t("방문 국가"), stats.countries],
                  [t("레이오버"), t("{0}일", stats.layoverDays)],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              {stats.top.length > 0 && (
                <section className="agenda log-top">
                  <h2>{t("자주 간 곳")}</h2>
                  {stats.top.map(([code, count]) => (
                    <p key={code}>
                      <span>
                        {cityName(code)} {code}
                      </span>
                      <em>{t("{0}회", count)}</em>
                      <i style={{ width: `${(count / stats.top[0][1]) * 100}%` }} />
                    </p>
                  ))}
                </section>
              )}
              <p className="log-note">
                {t("등록한 일정으로 계산한 값이라 공식 비행 기록과 다를 수 있어요.")}
              </p>
            </>
          )
        ) : (
          <>
            {stats.months.length === 0 && (
              <p className="agenda-empty">{t("아직 끝난 비행이 없어요.")}</p>
            )}
            {stats.months.map(([key, group]) => (
              <section className="agenda log-month" key={key}>
                <h2>
                  {t("{0}월", Number(key.slice(5)))}
                  <span>{t("{0}구간 · {1}", group.flights.length, formatFlightMinutes(group.minutes))}</span>
                </h2>
                <ul>
                  {group.flights.map((flight) => (
                    <li className="agenda-row" key={flight.id}>
                      <b>{flight.arr_airport ?? "–"}</b>
                      <div>
                        <strong>
                          {cityName(flight.dep_airport)} → {cityName(flight.arr_airport)}
                        </strong>
                        <small>
                          {flight.start_at!.slice(5, 10).replace("-", ".")}
                          {flight.flight_no ? ` · ${flight.flight_no}` : ""}
                        </small>
                      </div>
                      <span>{formatFlightMinutes(flightDurationMinutes(flight))}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {locked && lock(t("이전 기록은 Pro에서"))}
          </>
        )}
      </section>
    </main>
  );
}
function Community({
  role,
  go,
  openCity,
  notify,
}: {
  role: Role;
  go: (s: Screen) => void;
  openCity: (code: string) => void;
  notify: (message: string) => void;
}) {
  const [summary, setSummary] = useState<Map<string, CitySummary>>(new Map());
  const [query, setQuery] = useState("");
  const [continent, setContinent] = useState<Continent>("아시아");
  useEffect(() => {
    let mounted = true;
    requestJson<{ cities: CitySummary[] }>("/api/reviews")
      .then((data) => {
        if (mounted) setSummary(new Map(data.cities.map((item) => [item.airport, item])));
      })
      .catch(() => {
        if (mounted) notify(t("후기를 불러오지 못했어요."));
      });
    return () => {
      mounted = false;
    };
  }, [notify]);
  const word = query.trim().toLowerCase();
  // 검색 중에는 대륙과 상관없이 전체에서 찾는다
  const shown = cities.filter((item) =>
    word
      ? `${item.city} ${item.country} ${t(item.city)} ${t(item.country)} ${item.code}`.toLowerCase().includes(word)
      : item.continent === continent,
  );
  const countries = [...new Set(shown.map((item) => item.country))];
  return (
    <main className="screen calendar-screen">
      <section className="calendar-content">
        <AppHeader go={go} />
        <div className="month-toolbar">
          <h1>{t("체류지 후기")}</h1>
        </div>
        <input
          className="city-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("도시, 나라, 공항 코드")}
          aria-label={t("도시 검색")}
        />
        {!word && (
          <div className="continent-tabs" role="tablist" aria-label={t("대륙")}>
            {continents.map((item) => (
              <button
                key={item}
                role="tab"
                aria-selected={item === continent}
                className={item === continent ? "active" : ""}
                onClick={() => setContinent(item)}
              >
                {t(item)}
              </button>
            ))}
          </div>
        )}
        {countries.map((country) => (
          <section className="settings-section" key={country}>
            <h2>{t(country)}</h2>
            <div className="settings-list">
              {shown
                .filter((item) => item.country === country)
                .map((item) => {
                  const stat = summary.get(item.code);
                  return (
                    <button key={item.code} onClick={() => openCity(item.code)}>
                      <strong>
                        {t(item.city)} <small>{item.code}</small>
                      </strong>
                      <em>
                        {stat ? t("★ {0} · {1}개", stat.average.toFixed(1), stat.count) : t("첫 후기 대기 중")}
                      </em>
                      <b>›</b>
                    </button>
                  );
                })}
            </div>
          </section>
        ))}
        {countries.length === 0 && <p className="agenda-empty">{t("검색된 도시가 없어요.")}</p>}
      </section>
      <BottomNav active="community" go={go} role={role} />
    </main>
  );
}

function CityReviews({
  code,
  role,
  back,
  goRoster,
  notify,
}: {
  code: string;
  role: Role;
  back: () => void;
  goRoster: () => void;
  notify: (message: string) => void;
}) {
  const city = cityByCode.get(code);
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [rating, setRating] = useState(0);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [canWrite, setCanWrite] = useState(false);
  useEffect(() => {
    let mounted = true;
    fetchReviews(code)
      .then((data) => {
        if (!mounted) return;
        setReviews(data.reviews);
        setCanWrite(data.canWrite);
        const own = data.reviews.find((item) => item.mine);
        if (own) {
          setRating(own.rating);
          setText(own.body);
        }
      })
      .catch(() => {
        if (mounted) notify(t("후기를 불러오지 못했어요."));
      });
    return () => {
      mounted = false;
    };
  }, [code, notify]);
  const act = async (request: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await request();
      setReviews((await fetchReviews(code)).reviews);
      notify(done);
    } catch (error) {
      notify(error instanceof Error ? error.message : t("요청을 처리하지 못했어요."));
    } finally {
      setBusy(false);
    }
  };
  const mine = reviews?.find((item) => item.mine);
  const average = reviews?.length
    ? reviews.reduce((sum, item) => sum + item.rating, 0) / reviews.length
    : 0;
  return (
    <main className="screen form-screen">
      <TopBar title={city ? t("{0} 후기", t(city.city)) : t("후기")} onBack={back} />
      <section className="screen-body review-body">
        <div className="next-duty review-summary">
          <span>
            {t(city?.country ?? "")} · {code}
          </span>
          <strong>{reviews?.length ? `★ ${average.toFixed(1)}` : "–"}</strong>
          <small>
            {reviews === null
              ? t("후기를 불러오는 중이에요")
              : reviews.length
                ? t("후기 {0}개 · 모든 후기는 익명이에요", reviews.length)
                : t("아직 후기가 없어요. 첫 후기를 남겨보세요.")}
          </small>
        </div>
        {canWrite ? (
          <section className="agenda review-form">
            <h2>{mine ? t("내 후기 고치기") : t("후기 쓰기")}</h2>
            <div role="radiogroup" aria-label={t("별점")}>
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  role="radio"
                  aria-checked={rating === value}
                  aria-label={t("{0}점", value)}
                  className={value <= rating ? "on" : ""}
                  onClick={() => setRating(value)}
                >
                  ★
                </button>
              ))}
            </div>
            <textarea
              value={text}
              maxLength={1000}
              onChange={(event) => setText(event.target.value)}
              placeholder={t("호텔, 교통, 먹거리, 치안처럼 다음 승무원에게 도움이 될 이야기를 적어주세요. 이름은 표시되지 않아요.")}
              aria-label={t("후기 내용")}
            />
            <button
              className="button button-primary"
              disabled={busy || rating === 0 || text.trim().length < 10}
              onClick={() =>
                act(
                  () =>
                    requestJson("/api/reviews", {
                      method: "POST",
                      body: JSON.stringify({ airport: code, rating, body: text }),
                    }),
                  t("후기를 저장했어요."),
                )
              }
            >
              {mine ? t("후기 고치기") : t("익명으로 등록")}
            </button>
            {(rating === 0 || text.trim().length < 10) && (
              <p className="log-note">{t("별점을 고르고 10자 이상 쓰면 등록할 수 있어요.")}</p>
            )}
          </section>
        ) : role === "crew" && reviews ? (
          <div className="log-lock">
            <strong>{t("승무원 인증이 필요해요")}</strong>
            <p>{t("내 로스터 PDF를 한 번 등록하면 후기를 쓸 수 있어요.")}</p>
            <button className="button button-primary" onClick={goRoster}>
              {t("로스터 PDF 등록")}
            </button>
          </div>
        ) : (
          role !== "crew" && (
            <p className="agenda-empty">{t("후기는 승무원 계정만 쓸 수 있어요.")}</p>
          )
        )}
        {reviews?.map((item) => (
          <article className="agenda review-card" key={item.id}>
            <h2>
              <span>{stars(item.rating)}</span>
              {new Date(item.createdAt).toLocaleDateString(locale)}
              {item.mine && <em className="event-flight">{t("내 후기")}</em>}
            </h2>
            <p>{item.body}</p>
            {item.mine ? (
              <button
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(t("내 후기를 삭제할까요?"))) return;
                  setRating(0);
                  setText("");
                  void act(
                    () => requestJson(`/api/reviews?id=${item.id}`, { method: "DELETE" }),
                    t("후기를 삭제했어요."),
                  );
                }}
              >
                {t("삭제")}
              </button>
            ) : (
              <button
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(t("이 후기를 신고할까요? 신고한 후기는 내게 보이지 않아요."))) return;
                  void act(
                    () =>
                      requestJson("/api/reviews", {
                        method: "POST",
                        body: JSON.stringify({ action: "report", id: item.id }),
                      }),
                    t("신고했어요."),
                  );
                }}
              >
                {t("신고")}
              </button>
            )}
          </article>
        ))}
      </section>
    </main>
  );
}

function CalendarHome({
  role,
  duties,
  partner,
  month,
  loading,
  go,
  selectedDate,
  remove,
  selectDate,
  changeMonth,
  toast,
  subscription,
  primaryFriendId,
}: {
  role: Role;
  duties: Duty[];
  partner: PartnerState;
  month: string;
  loading: boolean;
  go: (s: Screen) => void;
  selectedDate: string;
  remove: (id: string) => Promise<void>;
  selectDate: (d: string) => void;
  changeMonth: (delta: number) => void;
  toast: (m: string) => void;
  subscription: Subscription;
  primaryFriendId: string | null;
}) {
  const cells = useMemo(() => {
    const [year, mon] = month.split("-").map(Number);
    const first = new Date(year, mon - 1, 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(year, mon - 1, 1 - offset);
    return Array.from({ length: 42 }, (_, i) => {
      const date = new Date(start);
      date.setDate(start.getDate() + i);
      const key = dateKey(date);
      return {
        key,
        day: date.getDate(),
        current: date.getMonth() === mon - 1,
        index: i,
      };
    });
  }, [month]);
  const primaryFriend =
    partner.friends.find((friend) => friend.user_id === primaryFriendId) ??
    partner.friends[0] ??
    null;
  const primaryFriendDuties = useMemo(
    () =>
      primaryFriend
        ? partner.friendDuties.filter(
            (duty) => duty.user_id === primaryFriend.user_id,
          )
        : [],
    [partner.friendDuties, primaryFriend],
  );
  const partnerName = primaryFriend?.display_name ?? friendWord;
  const flightStats = useMemo(() => {
    const trackedDuties = role === "crew" ? duties : primaryFriendDuties;
    const today = todayKey();
    let totalMinutes = 0;
    let completedMinutes = 0;
    for (const duty of trackedDuties) {
      if (duty.type !== "flight" || !dutyStart(duty).startsWith(month)) continue;
      const duration = flightDurationMinutes(duty);
      if (!duration) continue;
      totalMinutes += duration;
      if (dutyStart(duty) <= today) completedMinutes += duration;
    }
    return {
      totalMinutes,
      completedMinutes,
      percent: totalMinutes
        ? Math.min(100, Math.round((completedMinutes / totalMinutes) * 100))
        : 0,
    };
  }, [duties, month, primaryFriendDuties, role]);
  const selectedMine = dutiesOnDate(duties, selectedDate);
  const selectedPeer = dutiesOnDate(primaryFriendDuties, selectedDate);
  const agendaRow = (duty: Duty, own: boolean) => (
    <li className="agenda-row" key={duty.id}>
      <i className={`duty-dot ${isOffDay([duty]) ? "rest" : ""}`} />
      <span>
        <strong>{dutyLabel(duty)}</strong>
        <small>
          {own ? t("나") : partnerName} ·{" "}
          {duty.type === "flight"
            ? formatLocalFlightRange(duty)
            : formatDutyRange(duty)}
        </small>
        {duty.type === "flight" && formatKoreanFlightRange(duty) && (
          <small>{t("한국 시간 · {0}", formatKoreanFlightRange(duty))}</small>
        )}
        {own && duty.note && <small>{duty.note}</small>}
      </span>
      {own && (
        <button onClick={() => remove(duty.id)} aria-label={t("일정 삭제")}>
          {t("삭제")}
        </button>
      )}
    </li>
  );
  return (
    <main className="screen calendar-screen">
      <section className="calendar-content">
        <AppHeader go={go} />
        <div className="month-toolbar">
          <h1>{formatMonth(month)}</h1>
          <button aria-label={t("이전 달")} onClick={() => changeMonth(-1)}>
            ‹
          </button>
          <button
            className="today-button"
            onClick={() => {
              selectDate(todayKey());
              if (monthKey() === month) toast(t("이미 이번 달을 보고 있어요"));
              else changeMonth(0);
            }}
          >
            {t("오늘")}
          </button>
          <button aria-label={t("다음 달")} onClick={() => changeMonth(1)}>
            ›
          </button>
        </div>
        <div className="calendar-card">
        <div className="weekday-row">
          {[t("월"), t("화"), t("수"), t("목"), t("금"), t("토"), t("일")].map((d, i) => (
            <span className={i === 5 ? "sat" : i === 6 ? "sun" : ""} key={d}>
              {d}
            </span>
          ))}
        </div>
        <div className="calendar-grid">
          {cells.map(({ key, day, current, index }) => {
            const mine = dutiesOnDate(duties, key);
            const peer = dutiesOnDate(primaryFriendDuties, key);
            // 파트너는 친구(승무원) 일정이 주 내용, 승무원은 내 일정이 주 내용
            const work = (role === "partner" ? peer : mine).find(
              (duty) => !isOffDay([duty]),
            );
            const shared = isOffDay(mine) && isOffDay(peer);
            // 출근을 놓치는 쪽이 더 곤란하므로 같은 날이면 비행 표시가 휴무보다 우선
            const flight = (role === "partner" ? peer : mine).some(
              (duty) => duty.type === "flight",
            );
            const dow = index % 7;
            return (
              <button
                key={key}
                className={`day-cell ${!current ? "outside" : ""} ${flight ? "flight" : shared ? "shared" : isOffDay(mine) ? "off" : ""} ${key === todayKey() ? "today" : ""} ${key === selectedDate ? "selected" : ""}`}
                onClick={() => selectDate(key)}
                aria-pressed={key === selectedDate}
                aria-label={`${key}, ${[...mine, ...peer].map(dutyLabel).join(", ")}${shared ? t(", 같이 쉬는 날") : ""}`}
              >
                <span className={dow === 5 ? "sat" : dow === 6 ? "sun" : ""}>
                  {day}
                </span>
                {work && <em>{cellLabel(work)}</em>}
              </button>
            );
          })}
        </div>
        <p className="calendar-legend">
          <b className="flight" />
          {t("비행")}
          <b className="off" />
          {role === "partner" ? t("내 휴무") : t("휴무")}
          {primaryFriend && (
            <>
              <b className="shared" />
              {t("같이 쉬는 날")}
            </>
          )}
        </p>
        </div>
        <section className="agenda" aria-label={t("선택한 날짜 일정")}>
          <h2>
            {formatKoreanDate(selectedDate)}
            {isOffDay(selectedMine) && isOffDay(selectedPeer) && (
              <em className="event-off">{t("같이 쉬는 날")}</em>
            )}
          </h2>
          {selectedMine.length + selectedPeer.length ? (
            <ul>
              {selectedMine.map((d) => agendaRow(d, true))}
              {selectedPeer.map((d) => agendaRow(d, false))}
            </ul>
          ) : (
            <p className="agenda-empty">
              {loading
                ? t("일정을 동기화하는 중이에요")
                : duties.length === 0
                  ? t("아직 등록된 일정이 없어요. 아래 + 버튼으로 첫 일정을 추가해보세요.")
                  : t("이 날 등록된 일정이 없어요.")}
            </p>
          )}
        </section>
        {subscription.plan === "pro" ? (
          <button
            className="flight-line"
            aria-label={t("이번 달 비행시간 진행률, 비행 기록 열기")}
            disabled={role !== "crew"}
            onClick={() => go("logbook")}
          >
            <span>{t("{0}이번 달 비행", role === "partner" ? t("{0}님 ", partnerName) : "")}</span>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={flightStats.percent}
            >
              <i style={{ width: `${flightStats.percent}%` }} />
            </div>
            <strong>
              {formatFlightMinutes(flightStats.completedMinutes)} /{" "}
              {formatFlightMinutes(flightStats.totalMinutes)}
            </strong>
          </button>
        ) : (
          <button
            className="flight-line"
            onClick={() => go(role === "crew" ? "logbook" : "pro")}
          >
            <span>{role === "crew" ? t("비행 기록 · 통계") : t("이번 달 비행시간 통계")}</span>
            <b>Pro</b>
          </button>
        )}
      </section>
      <BottomNav active="calendar" go={go} role={role} />
    </main>
  );
}

function DutyForm({
  role,
  selectedDate,
  back,
  save,
  quick,
}: {
  role: Role;
  selectedDate: string;
  back: () => void;
  save: (payload: DutyPayload, again: boolean) => Promise<void>;
  quick: () => void;
}) {
  const allowed: DutyType[] =
    role === "partner"
      ? ["off", "leave"]
      : ["flight", "standby", "off", "layover", "training", "leave", "custom"];
  const [type, setType] = useState<DutyType>(
    role === "partner" ? "off" : "flight",
  );
  const [startDate, setStartDate] = useState(selectedDate);
  const [endDate, setEndDate] = useState(selectedDate);
  const [startAt, setStartAt] = useState(`${selectedDate}T09:00`);
  const [endAt, setEndAt] = useState(`${selectedDate}T17:00`);
  const [flightNo, setFlightNo] = useState("");
  const [dep, setDep] = useState("DOH");
  const [arr, setArr] = useState("");
  const [aircraft, setAircraft] = useState("");
  const [city, setCity] = useState("");
  const [hotel, setHotel] = useState("");
  const [note, setNote] = useState("");
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const allDay = type === "off" || type === "leave";
  const untitled = type === "custom" && !title.trim();
  const departureBasis = /^[A-Z]{3}$/.test(dep) ? dep : t("출발 공항");
  const arrivalBasis = /^[A-Z]{3}$/.test(arr) ? arr : t("도착 공항");
  const submit = async (again: boolean) => {
    setSaving(true);
    try {
      await save(
        {
          type,
          startDate: allDay ? startDate : undefined,
          endDate: allDay ? endDate : undefined,
          startAt: allDay ? undefined : startAt,
          endAt: allDay ? undefined : endAt,
          // 유형을 바꾸기 전에 적어둔 값이 다른 유형의 일정에 딸려 가지 않게 한다
          ...(type === "flight"
            ? { flightNo, depAirport: dep, arrAirport: arr, aircraft }
            : {}),
          ...(type === "layover" ? { layoverCity: city, hotelName: hotel } : {}),
          note,
          title,
        },
        again,
      );
      if (again) {
        setFlightNo("");
        setArr("");
        setNote("");
        setTitle("");
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <main className="screen form-screen duty-form-screen">
      <TopBar title={t("일정 추가")} onBack={back} close />
      <section className="screen-body duty-body">
        <div className="duty-tabs">
          {allowed.map((item) => (
            <button
              key={item}
              onClick={() => setType(item)}
              className={type === item ? "active" : ""}
            >
              {dutyLabels[item]}
            </button>
          ))}
        </div>
        {allDay ? (
          <div className="date-pair">
            <label className="field-label">
              {t("시작일")}
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  // 시작일만 뒤로 옮기면 종료일이 더 앞서게 되어 저장이 거절된다
                  if (endDate < e.target.value) setEndDate(e.target.value);
                }}
              />
            </label>
            <label className="field-label">
              {t("종료일")}
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </label>
          </div>
        ) : (
          <>
            {type === "custom" && (
              <label className="field-label">
                {t("일정 이름")}
                <input
                  value={title}
                  maxLength={20}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("예: 건강검진 · 친구에게도 보여요")}
                />
              </label>
            )}
            {type === "flight" && (
              <>
                <label className="field-label">
                  {t("편명")}
                  <input
                    value={flightNo}
                    onChange={(e) => setFlightNo(e.target.value.toUpperCase())}
                    placeholder={t("예: QR858")}
                  />
                </label>
                <div className="date-pair">
                  <label className="field-label">
                    {t("출발 공항")}
                    <input
                      value={dep}
                      maxLength={3}
                      onChange={(e) => setDep(e.target.value.toUpperCase())}
                    />
                  </label>
                  <label className="field-label">
                    {t("도착 공항")}
                    <input
                      value={arr}
                      maxLength={3}
                      onChange={(e) => setArr(e.target.value.toUpperCase())}
                      placeholder="ICN"
                    />
                  </label>
                </div>
                <div className="date-pair airport-time-pair">
                  <label className="field-label">
                    <span className="time-label-line">
                      {t("출발 시각")}
                      <b>{t("{0} 기준", departureBasis)}</b>
                    </span>
                    <input
                      type="datetime-local"
                      value={startAt}
                      aria-label={t("{0} 기준 출발 시각", departureBasis)}
                      onChange={(e) => setStartAt(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    <span className="time-label-line">
                      {t("도착 시각")}
                      <b>{t("{0} 기준", arrivalBasis)}</b>
                    </span>
                    <input
                      type="datetime-local"
                      value={endAt}
                      aria-label={t("{0} 기준 도착 시각", arrivalBasis)}
                      onChange={(e) => setEndAt(e.target.value)}
                    />
                  </label>
                </div>
                <p className="airport-time-note">
                  {t("◷ 출발과 도착 시각은 각 공항의 현지 시각으로 저장돼요")}
                </p>
                <label className="field-label">
                  {t("기종")}
                  <input
                    value={aircraft}
                    onChange={(e) => setAircraft(e.target.value)}
                    placeholder={t("예: Boeing 777-300ER")}
                  />
                </label>
              </>
            )}
            {type !== "flight" && (
              <div className="date-pair">
                <label className="field-label">
                  {t("시작 시각")}
                  <input
                    type="datetime-local"
                    value={startAt}
                    onChange={(e) => setStartAt(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  {t("종료 시각")}
                  <input
                    type="datetime-local"
                    value={endAt}
                    onChange={(e) => setEndAt(e.target.value)}
                  />
                </label>
              </div>
            )}
            {type === "layover" && (
              <>
                <label className="field-label">
                  {t("체류 도시")}
                  <input
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder={t("예: 서울")}
                  />
                </label>
                <label className="field-label">
                  {t("호텔명")}
                  <input
                    value={hotel}
                    onChange={(e) => setHotel(e.target.value)}
                    placeholder={t("나에게만 표시됩니다")}
                  />
                </label>
              </>
            )}
          </>
        )}
        <label className="field-label">
          {t("메모")}
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("나만 볼 수 있어요")}
          />
        </label>
        <p className="privacy-note">
          {t("▣ 기종, 호텔명, 메모는 친구에게 공유되지 않아요")}
        </p>
        {role === "crew" && (
          <button className="text-button" onClick={quick}>
            {t("빠른 입력 옵션 보기 →")}
          </button>
        )}
      </section>
      <div className="dual-sticky">
        <button
          className="button button-ghost"
          disabled={saving || untitled}
          onClick={() => submit(true)}
        >
          {t("저장 후 계속 등록")}
        </button>
        <button
          className="button button-primary"
          disabled={saving || untitled}
          onClick={() => submit(false)}
        >
          {saving ? t("저장 중…") : t("저장")}
        </button>
      </div>
    </main>
  );
}

function QuickEntry({
  month,
  duties,
  back,
  create,
  roster,
  reset,
}: {
  month: string;
  duties: Duty[];
  back: () => void;
  create: () => void;
  roster: () => void;
  reset: () => Promise<void>;
}) {
  const [working, setWorking] = useState(false);
  const doReset = async () => {
    if (
      !window.confirm(
        t("{0} 일정 {1}건을 초기화할까요?", formatMonth(month), duties.length),
      )
    )
      return;
    setWorking(true);
    try {
      await reset();
    } finally {
      setWorking(false);
    }
  };
  return (
    <main className="screen form-screen">
      <TopBar title={t("빠른 입력")} onBack={back} />
      <section className="screen-body quick-body">
        <div className="page-intro">
          <h1>{t("이번 달 일정을 빠르게 등록하세요")}</h1>
          <p>{t("자주 쓰는 방법을 선택하면 입력 시간을 줄일 수 있어요")}</p>
        </div>
        <button className="quick-card ai" onClick={roster}>
          <span>✦</span>
          <span>
            <strong>{t("보안 로스터 PDF 분석")}</strong>
            <small>{t("비행·휴무·대기·교육 일정을 한 번에 가져오기")}</small>
          </span>
          <b>›</b>
        </button>
        {[
          ["▱", t("계속 등록"), t("저장 후 화면을 닫지 않고 다음 일정 입력")],
          ["▤", t("기존 일정 복제"), t("최근 일정의 값을 참고해 새 일정 추가")],
          ["↻", t("반복 일정 만들기"), t("같은 유형의 일정을 이어서 등록")],
        ].map(([icon, title, desc], index) => (
          <button
            className={`quick-card ${index === 0 ? "primary" : ""}`}
            key={title}
            onClick={create}
          >
            <span>{icon}</span>
            <span>
              <strong>{title}</strong>
              <small>{desc}</small>
            </span>
            <b>›</b>
          </button>
        ))}
        <button
          className="quick-card danger"
          disabled={working || duties.length === 0}
          onClick={doReset}
        >
          <span>♲</span>
          <span>
            <strong>{t("{0} 일정 초기화", formatMonth(month))}</strong>
            <small>{t("현재 저장된 {0}건을 확인 후 삭제", duties.length)}</small>
          </span>
          <b>›</b>
        </button>
        <h2>{t("최근 입력")}</h2>
        <div className="recent-list">
          {duties
            .slice(-3)
            .reverse()
            .map((duty) => (
              <div key={duty.id}>
                <span>
                  <strong>{dutyLabels[duty.type]}</strong> · {dutyLabel(duty)}
                </span>
                <button onClick={create}>{t("참고")}</button>
              </div>
            ))}
          {duties.length === 0 && (
            <div>
              <span>{t("최근 입력한 일정이 없어요.")}</span>
            </div>
          )}
        </div>
      </section>
      <div className="sticky-action">
        <button className="button button-primary" onClick={create}>
          {t("새 일정 계속 등록")}
        </button>
      </div>
    </main>
  );
}

function RosterImport({
  back,
  importItems,
  freeLeft,
  goPro,
  verifying = false,
  chooseRole,
}: {
  back: () => void;
  importItems: (items: RosterItem[]) => Promise<void>;
  freeLeft: number | null;
  goPro: () => void;
  verifying?: boolean;
  chooseRole?: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [analysis, setAnalysis] = useState<RosterAnalysis | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [fileInputKey, setFileInputKey] = useState(0);

  const chooseFile = (next: File | null) => {
    setError("");
    setAnalysis(null);
    setSelected(new Set());
    if (!next) {
      setFile(null);
      return;
    }
    if (
      next.type !== "application/pdf" &&
      !next.name.toLowerCase().endsWith(".pdf")
    ) {
      setFile(null);
      setError(t("PDF 파일만 선택할 수 있어요."));
      return;
    }
    if (next.size > 12 * 1024 * 1024) {
      setFile(null);
      setError(t("PDF 크기는 12MB 이하여야 해요."));
      return;
    }
    setFile(next);
  };

  const analyze = async () => {
    if (!file || analyzing) return;
    setAnalyzing(true);
    setError("");
    try {
      const { analyzeRosterPdfLocally } = await import("./roster-local-parser");
      const localAnalysis = await analyzeRosterPdfLocally(file);
      setAnalysis(localAnalysis);
      setSelected(new Set(localAnalysis.items.map((item) => item.id)));
      setFile(null);
      setFileInputKey((value) => value + 1);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("PDF를 분석하지 못했어요."),
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const updateItem = (id: string, patch: Partial<LocalRosterItem>) => {
    setAnalysis((current) =>
      current
        ? {
            ...current,
            items: current.items.map((item) =>
              item.id === id ? { ...item, ...patch } : item,
            ),
          }
        : current,
    );
  };

  const toggleItem = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitImport = async () => {
    if (!analysis || importing) return;
    const chosen = analysis.items.filter((item) => selected.has(item.id));
    if (chosen.length === 0) {
      setError(t("등록할 일정을 한 개 이상 선택해주세요."));
      return;
    }
    setImporting(true);
    setError("");
    try {
      await importItems(chosen);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : t("일정을 등록하지 못했어요."),
      );
    } finally {
      setImporting(false);
    }
  };

  const counts = analysis
    ? analysis.items.reduce<Record<string, number>>((acc, item) => {
        acc[item.type] = (acc[item.type] ?? 0) + 1;
        return acc;
      }, {})
    : {};

  return (
    <main className="screen form-screen roster-screen">
      <TopBar title={verifying ? t("승무원 인증") : t("보안 로스터 분석")} onBack={back} />
      <section className="screen-body roster-body">
        <div className="page-intro">
          <h1>
            {verifying
              ? t("내 로스터 PDF로 승무원 인증을 해주세요")
              : t("로스터 PDF를 일정으로 바꿔드려요")}
          </h1>
          <p>
            {verifying
              ? t("비행이 3편 이상 든 본인 로스터를 등록하면 바로 시작할 수 있어요. 다른 계정이 이미 등록한 로스터로는 인증되지 않아요.")
              : t("PDF를 기기 안에서 읽고 비행·휴무·교육만 안전하게 정리해요")}
          </p>
          {chooseRole && (
            <button className="text-button" onClick={chooseRole}>
              {t("승무원이 아니에요 · 역할 다시 고르기")}
            </button>
          )}
        </div>
        <label
          className={`roster-dropzone ${dragging ? "dragging" : ""} ${file ? "has-file" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            chooseFile(event.dataTransfer.files[0] ?? null);
          }}
        >
          <input
            key={fileInputKey}
            type="file"
            accept="application/pdf,.pdf"
            onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
          />
          <span>{file ? "✓" : "PDF"}</span>
          <strong>{file ? file.name : t("PDF를 선택하거나 여기에 놓으세요")}</strong>
          <small>
            {file
              ? t("{0}KB · 분석 준비 완료", (file.size / 1024).toFixed(0))
              : t("최대 12MB · 항공사 로스터 PDF")}
          </small>
        </label>
        <div className="roster-privacy">
          <span>▣</span>
          <p>
            {t("PDF 원본과 전체 텍스트는 서버나 AI로 전송하지 않아요. 기기에서 날짜·비행 경로·휴무·교육만 추출하고 원본은 즉시 메모리에서 제거해요.")}
          </p>
        </div>
        {error && <p className="roster-error">{error}</p>}
        {freeLeft === 0 ? (
          <button className="button button-primary roster-analyze-button" onClick={goPro}>
            {t("무료 2회를 모두 썼어요 · Pro로 계속 등록하기")}
          </button>
        ) : (
          <button
            className="button button-primary roster-analyze-button"
            disabled={!file || analyzing}
            onClick={analyze}
          >
            {analyzing
              ? t("기기에서 로스터를 읽는 중…")
              : freeLeft === null
                ? t("보안 분석 시작")
                : t("보안 분석 시작 · 무료 {0}회 남음", freeLeft)}
          </button>
        )}
        {analyzing && (
          <div className="roster-progress" role="status">
            <span className="loading-spinner" />
            <span>
              <strong>{t("기기 안에서 날짜 열을 읽고 있어요")}</strong>
              <small>{t("원본 PDF는 외부로 전송되지 않아요.")}</small>
            </span>
          </div>
        )}

        {analysis && !analyzing && (
          <>
            <section className="roster-summary">
              <span>{t("✦ 분석 완료")}</span>
              <h2>{analysis.summary}</h2>
              <p>
                {analysis.periodStart} - {analysis.periodEnd}
              </p>
              <small>{analysis.timezoneNote}</small>
              <div>
                {Object.entries(counts).map(([type, count]) => (
                  <em key={type}>
                    {dutyLabels[type as DutyType]} {count}
                  </em>
                ))}
              </div>
            </section>
            <div className="roster-list-heading">
              <span>
                <strong>{t("등록할 일정")}</strong>
                <small>{t("{0}/{1}개 선택", selected.size, analysis.items.length)}</small>
              </span>
              <button
                onClick={() =>
                  setSelected(
                    selected.size === analysis.items.length
                      ? new Set()
                      : new Set(analysis.items.map((item) => item.id)),
                  )
                }
              >
                {selected.size === analysis.items.length ? t("전체 해제") : t("전체 선택")}
              </button>
            </div>
            <div className="roster-items">
              {analysis.items.map((item) => {
                // 교육도 로스터에서는 날짜만 온다
                const isAllDay = !item.startAt;
                const isEditing = editing === item.id;
                const confidence = Math.max(
                  0,
                  Math.min(100, Math.round(Number(item.confidence || 0) * 100)),
                );
                return (
                  <article
                    className={`roster-item ${selected.has(item.id) ? "selected" : ""}`}
                    key={item.id}
                  >
                    <div className="roster-item-head">
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.has(item.id)}
                          onChange={() => toggleItem(item.id)}
                        />
                        <span>
                          <strong>
                            {dutyLabels[item.type]}
                            {item.type === "flight" &&
                              ` ${item.flightNo || ""} ${item.depAirport || t("출발")} → ${item.arrAirport || t("도착")}`}
                          </strong>
                          <small>
                            {isAllDay
                              ? item.endDate
                                ? `${item.startDate} - ${item.endDate}`
                                : item.startDate
                              : item.endAt
                                ? `${item.startAt?.replace("T", " ")} - ${item.endAt.replace("T", " ")}`
                                : item.startAt?.replace("T", " ")}
                          </small>
                        </span>
                      </label>
                      <button onClick={() => setEditing(isEditing ? null : item.id)}>
                        {isEditing ? t("닫기") : t("수정")}
                      </button>
                    </div>
                    <div className="roster-item-meta">
                      <span>{t("기기에서 추출")}</span>
                      <span className={confidence < 75 ? "low" : ""}>{t("신뢰도 {0}%", confidence)}</span>
                    </div>
                    {item.note && <p>{item.note}</p>}
                    {isEditing && (
                      <div className="roster-editor">
                        <label className="field-label">
                          {t("일정 유형")}
                          <select
                            className="select-field"
                            value={item.type}
                            onChange={(event) =>
                              updateItem(item.id, {
                                type: event.target.value as LocalRosterItem["type"],
                              })
                            }
                          >
                            {(["flight", "off", "training"] as const).map(
                              (value) => (
                                <option value={value} key={value}>
                                  {dutyLabels[value]}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                        {isAllDay ? (
                          <div className="date-pair">
                            <label className="field-label">
                              {t("시작일")}
                              <input
                                type="date"
                                value={item.startDate ?? ""}
                                onChange={(event) =>
                                  updateItem(item.id, { startDate: event.target.value })
                                }
                              />
                            </label>
                            <label className="field-label">
                              {t("종료일")}
                              <input
                                type="date"
                                value={item.endDate ?? ""}
                                onChange={(event) =>
                                  updateItem(item.id, { endDate: event.target.value })
                                }
                              />
                            </label>
                          </div>
                        ) : (
                          <div className="date-pair">
                            <label className="field-label">
                              {t("시작 시각")}
                              <input
                                type="datetime-local"
                                value={item.startAt ?? ""}
                                onChange={(event) =>
                                  updateItem(item.id, { startAt: event.target.value })
                                }
                              />
                            </label>
                            <label className="field-label">
                              {t("종료 시각")}
                              <input
                                type="datetime-local"
                                value={item.endAt ?? ""}
                                onChange={(event) =>
                                  updateItem(item.id, { endAt: event.target.value })
                                }
                              />
                            </label>
                          </div>
                        )}
                        {item.type === "flight" && (
                          <>
                            <label className="field-label">
                              {t("편명")}
                              <input
                                maxLength={12}
                                value={item.flightNo ?? ""}
                                onChange={(event) =>
                                  updateItem(item.id, {
                                    flightNo: event.target.value.toUpperCase(),
                                  })
                                }
                              />
                            </label>
                            <div className="date-pair">
                              <label className="field-label">
                                {t("출발 공항")}
                                <input
                                  maxLength={3}
                                  value={item.depAirport ?? ""}
                                  onChange={(event) =>
                                    updateItem(item.id, {
                                      depAirport: event.target.value.toUpperCase(),
                                    })
                                  }
                                />
                              </label>
                              <label className="field-label">
                                {t("도착 공항")}
                                <input
                                  maxLength={3}
                                  value={item.arrAirport ?? ""}
                                  onChange={(event) =>
                                    updateItem(item.id, {
                                      arrAirport: event.target.value.toUpperCase(),
                                    })
                                  }
                                />
                              </label>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>
      {analysis && !analyzing && (
        <div className="sticky-action">
          <button
            className="button button-primary"
            disabled={selected.size === 0 || importing}
            onClick={submitImport}
          >
            {importing ? t("일정을 등록하는 중…") : t("선택한 {0}개 일정 등록", selected.size)}
          </button>
        </div>
      )}
    </main>
  );
}

function FriendPage({
  role,
  duties,
  partner,
  subscription,
  primaryFriendId,
  setPrimaryFriend,
  month,
  go,
  back,
  createInvite,
  acceptInvite,
  removeFriend,
  blockFriend,
  changeMonth,
  toast,
}: {
  role: Role;
  duties: Duty[];
  partner: PartnerState;
  subscription: Subscription;
  primaryFriendId: string | null;
  setPrimaryFriend: (friendId: string) => void;
  month: string;
  go: (s: Screen) => void;
  back: () => void;
  createInvite: () => Promise<{ code: string; expiresAt: string }>;
  acceptInvite: (code: string) => Promise<void>;
  removeFriend: (friendId: string) => Promise<void>;
  blockFriend: (friendId: string) => Promise<void>;
  changeMonth: (delta: number) => void;
  toast: (m: string) => void;
}) {
  const [code, setCode] = useState("");
  // 서버는 코드의 해시만 가지고 있어 다시 보여줄 수 없다. 만든 코드는 이 기기에 남겨 두고, 아직 쓸 수 있는 코드일 때만 보여준다.
  const [storedInvite, setStoredInvite] = useState<{
    code: string;
    expiresAt: string;
  } | null>(() => {
    try {
      return JSON.parse(window.localStorage.getItem("crewsync-invite") ?? "null");
    } catch {
      return null;
    }
  });
  const issued =
    storedInvite && partner.invite?.code_hint && storedInvite.code.endsWith(partner.invite.code_hint)
      ? storedInvite
      : null;
  const [busy, setBusy] = useState(false);
  const atFreeFriendLimit =
    subscription.plan !== "pro" && partner.friends.length >= freeFriendLimit;
  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  // 고른 친구가 없거나 목록에서 사라지면 메인 친구 → 첫 친구 순으로 보여줌
  const selectedFriend =
    partner.friends.find((friend) => friend.user_id === selectedFriendId) ??
    partner.friends.find((friend) => friend.user_id === primaryFriendId) ??
    partner.friends[0] ??
    null;
  const selectedDuties = selectedFriend
    ? partner.friendDuties.filter((duty) => duty.user_id === selectedFriend.user_id)
    : [];
  // 친구나 달이 바뀌면 상세 일정은 접힌 상태로 (펼친 대상을 키로 기억)
  const scheduleKey = `${selectedFriend?.user_id ?? ""}:${month}`;
  const [expandedScheduleKey, setExpandedScheduleKey] = useState<string | null>(null);
  const scheduleExpanded = expandedScheduleKey === scheduleKey;
  const cells = useMemo(() => {
    const [year, mon] = month.split("-").map(Number);
    const first = new Date(year, mon - 1, 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(year, mon - 1, 1 - offset);
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return {
        key: dateKey(date),
        day: date.getDate(),
        current: date.getMonth() === mon - 1,
        index,
      };
    });
  }, [month]);
  const sharedDays = cells.filter(
    (cell) =>
      cell.current &&
      isOffDay(dutiesOnDate(duties, cell.key)) &&
      isOffDay(dutiesOnDate(selectedDuties, cell.key)),
  );
  const create = async () => {
    setBusy(true);
    try {
      const created = await createInvite();
      setStoredInvite(created);
      try {
        window.localStorage.setItem("crewsync-invite", JSON.stringify(created));
      } catch {}
    } finally {
      setBusy(false);
    }
  };
  const accept = async () => {
    setBusy(true);
    try {
      await acceptInvite(code);
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="screen form-screen link-screen">
      <TopBar title={t("친구")} onBack={back} />
      <section className="screen-body link-body">
        <div className="page-intro friend-intro">
          <span>
            <h1>{t("친구 시간표")}</h1>
            <p>{t("등록된 친구를 누르면 이번 달 일정을 볼 수 있어요")}</p>
          </span>
          <b>{subscription.plan === "pro" ? t("{0}명", partner.friends.length) : `${partner.friends.length}/${freeFriendLimit}`}</b>
        </div>

        {selectedFriend && (
          <section className="shared-days">
            <span>{t("{0}님과 같이 쉬는 날 · {1}", selectedFriend.display_name, formatMonth(month))}</span>
            <strong>{t("{0}일", sharedDays.length)}</strong>
            {sharedDays.length > 0 && (
              <div>
                {sharedDays.map((cell) => (
                  <em key={cell.key}>{t("{0}일 {1}", cell.day, [t("월"), t("화"), t("수"), t("목"), t("금"), t("토"), t("일")][cell.index % 7])}</em>
                ))}
              </div>
            )}
          </section>
        )}

        {partner.friends.length ? (
          <div className="friend-list" aria-label={t("등록된 친구")}>
            {partner.friends.map((friend) => {
              const today = dutiesOnDate(
                partner.friendDuties.filter((duty) => duty.user_id === friend.user_id),
                todayKey(),
              )[0];
              return (
              <button
                className={friend.user_id === selectedFriend?.user_id ? "active" : ""}
                key={friend.user_id}
                onClick={() => setSelectedFriendId(friend.user_id)}
              >
                <span className="avatar avatar-medium">{friend.display_name.slice(0, 1)}</span>
                <span>
                  <strong>{friend.display_name}</strong>
                  <small>
                    {friend.role === "crew"
                      ? `${friend.airline ?? t("승무원")}${friend.base_airport ? ` · ${friend.base_airport}` : ""}`
                      : friendWord}
                    {friend.user_id === primaryFriendId ? t(" · 메인") : ""}
                  </small>
                </span>
                {today && (
                  <em className={`event-${today.type}`}>{t("오늘 {0}", typeLabel(today))}</em>
                )}
              </button>
              );
            })}
          </div>
        ) : (
          <div className="empty-card">{t("아직 등록된 친구가 없어요. 초대 코드로 첫 친구를 추가해보세요.")}</div>
        )}

        {selectedFriend && (
          <section className="friend-calendar-card">
            <div className="friend-calendar-heading">
              <span>
                <strong>{t("{0}님의 시간표", selectedFriend.display_name)}</strong>
              </span>
              <div className="friend-actions">
                <button
                  className={`primary-friend-button ${selectedFriend.user_id === primaryFriendId ? "is-primary" : ""}`}
                  disabled={selectedFriend.user_id === primaryFriendId}
                  aria-pressed={selectedFriend.user_id === primaryFriendId}
                  onClick={() => setPrimaryFriend(selectedFriend.user_id)}
                >
                  {selectedFriend.user_id === primaryFriendId ? t("메인으로 보는 중") : t("메인으로 설정")}
                </button>
                <button
                  disabled={busy}
                  onClick={async () => {
                    if (!window.confirm(t("{0}님을 친구에서 삭제할까요?", selectedFriend.display_name))) return;
                    setBusy(true);
                    try {
                      await removeFriend(selectedFriend.user_id);
                      setSelectedFriendId(null);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {t("삭제")}
                </button>
                <button
                  className="block-friend-button"
                  disabled={busy}
                  onClick={async () => {
                    if (!window.confirm(t("{0}님을 차단할까요? 서로의 일정이 보이지 않고 다시 친구 등록할 수 없어요.", selectedFriend.display_name))) return;
                    setBusy(true);
                    try {
                      await blockFriend(selectedFriend.user_id);
                      setSelectedFriendId(null);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {t("차단")}
                </button>
              </div>
            </div>
            <div className="month-toolbar friend-month-toolbar">
              <h2>{formatMonth(month)}</h2>
              <button aria-label={t("이전 달")} onClick={() => changeMonth(-1)}>‹</button>
              <button className="today-button" onClick={() => changeMonth(0)}>{t("오늘")}</button>
              <button aria-label={t("다음 달")} onClick={() => changeMonth(1)}>›</button>
            </div>
            <div className="weekday-row">
              {[t("월"), t("화"), t("수"), t("목"), t("금"), t("토"), t("일")].map((day, index) => (
                <span className={index === 5 ? "sat" : index === 6 ? "sun" : ""} key={day}>{day}</span>
              ))}
            </div>
            <div className="calendar-grid friend-calendar-grid">
              {cells.map(({ key, day, current, index }) => {
                const events = dutiesOnDate(selectedDuties, key);
                return (
                  <div className={`day-cell ${!current ? "outside" : ""} ${events.some((event) => event.type === "flight") ? "flight" : isOffDay(events) ? "off" : ""} ${key === todayKey() ? "today" : ""}`} key={key}>
                    <span className={index % 7 === 5 ? "sat" : index % 7 === 6 ? "sun" : ""}>{day}</span>
                    {events.filter((event) => !isOffDay([event])).slice(0, 1).map((event) => (
                      <em key={event.id}>{cellLabel(event)}</em>
                    ))}
                  </div>
                );
              })}
            </div>
            <button
              className="friend-schedule-toggle"
              aria-expanded={scheduleExpanded}
              onClick={() => setExpandedScheduleKey(scheduleExpanded ? null : scheduleKey)}
            >
              <span>{t("상세 일정 {0}개", selectedDuties.length)}</span>
              <b>{scheduleExpanded ? t("접기") : t("펼치기")}</b>
            </button>
            {scheduleExpanded && (
              <div className="friend-schedule-list">
                {selectedDuties.length ? selectedDuties.map((duty) => (
                  <article className={`saved-duty ${duty.type}`} key={duty.id}>
                    <div><Mark tone={["off", "leave"].includes(duty.type) ? "green" : "blue"}>{typeLabel(duty)}</Mark></div>
                    <strong>{dutyLabel(duty)}</strong>
                    <span>{duty.type === "flight" ? formatLocalFlightRange(duty) : formatDutyRange(duty)}</span>
                    {duty.type === "flight" && formatKoreanFlightRange(duty) && (
                      <span className="korea-time">{t("한국 시간 · {0}", formatKoreanFlightRange(duty))}</span>
                    )}
                  </article>
                )) : <div className="empty-card">{t("이번 달에 공유된 일정이 없어요.")}</div>}
              </div>
            )}
          </section>
        )}

        <section className="friend-add-card">
          <h2>{t("친구 등록")}</h2>
          <p>
            {atFreeFriendLimit
              ? t("무료 플랜의 친구 5명 한도에 도달했어요. Pro에서는 무제한으로 등록할 수 있어요.")
              : t("내 코드를 공유하거나 친구에게 받은 코드를 입력하세요.")}
          </p>
          {atFreeFriendLimit && (
            <button className="button button-primary friend-upgrade-button" onClick={() => go("pro")}>
              {t("Pro로 친구 무제한 등록하기")}
            </button>
          )}
          {!atFreeFriendLimit && <>
          {issued ? (
            <article className="invite-card">
              <span>{t("내 초대 코드")}</span>
              <strong>{issued.code}</strong>
              <p>{t("{0}까지", new Date(issued.expiresAt).toLocaleDateString(locale))}</p>
              <div>
                <button onClick={() => { navigator.clipboard.writeText(issued.code); toast(t("초대 코드를 복사했어요")); }}>{t("복사")}</button>
                <button onClick={() => {
                  if (navigator.share) navigator.share({ title: t("Roloo 친구 초대"), text: issued.code });
                  else navigator.clipboard.writeText(issued.code);
                }}>{t("공유")}</button>
              </div>
            </article>
          ) : (
            <button className="button button-outline" disabled={busy} onClick={create}>{t("내 초대 코드 만들기")}</button>
          )}
          <div className="code-divider"><span />{t("친구 코드 입력")}<span /></div>
          <input
            className="code-input"
            value={code}
            maxLength={9}
            onChange={(event) => {
              // 넷째 글자 뒤에 바로 "-"를 붙이면 지워도 다시 생겨서 앞 글자를 못 고친다
              const raw = event.target.value.toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 8);
              setCode(raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw);
            }}
            placeholder="ABCD-EFGH"
            aria-label={t("친구 초대 코드")}
          />
          <button className="button button-primary" disabled={code.length < 9 || busy} onClick={accept}>{t("친구 등록하기")}</button>
          </>}
        </section>

        <article className="share-info">
          <h2>{t("친구에게 공유되는 정보")}</h2>
          <p>{t("✓ 비행 날짜와 출발·도착 공항")}</p>
          <p>{t("✓ 출발·도착 현지 시각과 한국 시각")}</p>
          <p>{t("✓ 휴무·교육 등 일정 유형")}</p>
          <div>{t("기종, 호텔명, 메모는 공유되지 않아요")}</div>
        </article>
      </section>
      <BottomNav active="link" go={go} role={role} />
    </main>
  );
}

function Toggle({
  on,
  setOn,
  label,
  disabled = false,
}: {
  on: boolean;
  setOn: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`toggle ${on ? "on" : ""}`}
      onClick={() => setOn(!on)}
    >
      <span />
    </button>
  );
}
function base64UrlToBytes(value: string) {
  const padded = `${value.replace(/-/g, "+").replace(/_/g, "/")}${"=".repeat((4 - (value.length % 4)) % 4)}`;
  const raw = window.atob(padded);
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}
function NotificationSettings({
  role,
  value,
  go,
  save,
}: {
  role: Role;
  value: NotificationState;
  go: (s: Screen) => void;
  save: (value: NotificationState) => Promise<void>;
}) {
  const [settings, setSettings] = useState(value);
  const [saving, setSaving] = useState(false);
  const [pushStatus, setPushStatus] = useState<
    "checking" | "unsupported" | "default" | "denied" | "enabled"
  >("checking");
  const [pushBusy, setPushBusy] = useState(false);
  useEffect(() => {
    let active = true;
    (async () => {
      if (isNativeApp()) {
        if (nativePushUnavailable()) {
          if (active) setPushStatus("unsupported");
          return;
        }
        await installNativeNotificationNavigation();
        const permission = await getNativePushPermission();
        if (permission === "denied") {
          if (active) setPushStatus("denied");
          return;
        }
        const state = await requestJson<{ subscribed: boolean }>("/api/push");
        if (active) {
          setPushStatus(
            permission === "granted" && state.subscribed
              ? "enabled"
              : "default",
          );
        }
        return;
      }
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        if (active) setPushStatus("unsupported");
        return;
      }
      if (Notification.permission === "denied") {
        if (active) setPushStatus("denied");
        return;
      }
      const registration = await navigator.serviceWorker.register("/crew-sw.js");
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await requestJson("/api/push", {
          method: "POST",
          body: JSON.stringify(subscription.toJSON()),
        });
      }
      if (active) setPushStatus(subscription ? "enabled" : "default");
    })().catch(() => {
      if (active) setPushStatus("unsupported");
    });
    return () => {
      active = false;
    };
  }, []);
  const enablePush = async () => {
    setPushBusy(true);
    try {
      if (isNativeApp()) {
        const token = await registerNativePush();
        await requestJson("/api/push", {
          method: "POST",
          body: JSON.stringify({ platform: "android", token }),
        });
        setPushStatus("enabled");
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setPushStatus(permission === "denied" ? "denied" : "default");
        return;
      }
      const state = await requestJson<{ publicKey: string }>("/api/push");
      const registration = await navigator.serviceWorker.register("/crew-sw.js");
      let subscription = await registration.pushManager.getSubscription();
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToBytes(state.publicKey),
      });
      await requestJson("/api/push", {
        method: "POST",
        body: JSON.stringify(subscription.toJSON()),
      });
      setPushStatus("enabled");
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : t("알림을 연결하지 못했어요."),
      );
    } finally {
      setPushBusy(false);
    }
  };
  const testPush = async () => {
    setPushBusy(true);
    try {
      const result = await requestJson<{ sent: number }>("/api/push", {
        method: "POST",
        body: JSON.stringify({ action: "test" }),
      });
      if (!result.sent) throw new Error(t("연결된 알림 기기를 찾지 못했어요."));
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : t("테스트 알림을 보내지 못했어요."),
      );
    } finally {
      setPushBusy(false);
    }
  };
  const update = async (key: keyof NotificationState, next: boolean) => {
    const previous = settings;
    const changed = { ...settings, [key]: next };
    setSettings(changed);
    setSaving(true);
    try {
      await save(changed);
    } catch {
      setSettings(previous);
    } finally {
      setSaving(false);
    }
  };
  const rows: [keyof NotificationState, string, string][] = [
    ["mine", t("내 비행 3시간 전"), t("내 출발 일정을 미리 알려드려요")],
    ["partnerPre", t("친구 비행 3시간 전"), t("친구의 비행 시작 전 알림")],
    [
      "partnerPost",
      t("친구 비행 종료 예정"),
      t("도착 확정이 아닌 예정 시각 안내"),
    ],
  ];
  return (
    <main className="screen form-screen notifications-screen">
      <TopBar title={t("알림 설정")} onBack={() => go("settings")} />
      <section className="screen-body settings-body">
        <div className={`push-setup-card ${pushStatus === "enabled" ? "enabled" : ""}`}>
          <span>
            <strong>
              {pushStatus === "enabled" ? t("휴대폰 알림 연결됨") : t("휴대폰 알림 받기")}
            </strong>
            <small>
              {pushStatus === "unsupported"
                ? nativePushUnavailable()
                  ? t("iOS 앱 알림은 준비 중이에요")
                  : t("아이폰은 홈 화면에 추가한 뒤 알림을 켜주세요")
                : pushStatus === "denied"
                  ? isNativeApp()
                    ? t("기기 설정에서 알림 권한을 허용해주세요")
                    : t("브라우저 설정에서 알림 권한을 허용해주세요")
                  : pushStatus === "enabled"
                    ? t("앱을 닫아도 일정 알림을 받을 수 있어요")
                    : t("한 번만 허용하면 이 기기로 알려드려요")}
            </small>
          </span>
          {pushStatus === "enabled" ? (
            <button disabled={pushBusy} onClick={testPush}>
              {t("테스트")}
            </button>
          ) : (
            <button
              disabled={
                pushBusy ||
                ["checking", "unsupported", "denied"].includes(pushStatus)
              }
              onClick={enablePush}
            >
              {pushBusy ? t("연결 중") : t("알림 켜기")}
            </button>
          )}
        </div>
        <div className="setting-card single">
          <span>
            <strong>{t("전체 알림")}</strong>
            <small>{saving ? t("저장 중…") : t("Roloo의 모든 알림")}</small>
          </span>
          <Toggle
            label={t("전체 알림")}
            on={settings.all}
            setOn={(v) => update("all", v)}
          />
        </div>
        <h2>{t("비행 알림")}</h2>
        <div className="setting-card grouped">
          {rows.map(([key, title, sub]) => (
            <div className="setting-row" key={key}>
              <span>
                <strong>{title}</strong>
                <small>{sub}</small>
              </span>
              <Toggle
                disabled={!settings.all}
                label={title}
                on={Boolean(settings[key])}
                setOn={(v) => update(key, v)}
              />
            </div>
          ))}
        </div>
        <h2>{t("일정 알림")}</h2>
        <div className="setting-card grouped">
          <div className="setting-row">
            <span>
              <strong>{t("로스터 변경")}</strong>
              <small>{t("상대 일정이 변경되면 알려드려요")}</small>
            </span>
            <Toggle
              disabled={!settings.all}
              label={t("로스터 변경")}
              on={settings.roster}
              setOn={(v) => update("roster", v)}
            />
          </div>
          <div className="setting-row">
            <span>
              <strong>{t("같은 날짜 휴무 D-1")}</strong>
              <small>{t("전날 오전 9시에 알려드려요")}</small>
            </span>
            <Toggle
              disabled={!settings.all}
              label={t("같은 날짜 휴무")}
              on={settings.shared}
              setOn={(v) => update("shared", v)}
            />
          </div>
        </div>
        <h2>{t("개인정보 보호")}</h2>
        <div className="setting-card single privacy-setting">
          <span>
            <strong>{t("잠금화면 상세 숨기기")}</strong>
            <small>{t("알림 내용을 ‘새 알림이 있어요’로 표시")}</small>
          </span>
          <Toggle
            label={t("잠금화면 상세 숨기기")}
            on={settings.private}
            setOn={(v) => update("private", v)}
          />
        </div>
        <div className="setting-card timezone-row">
          <span>
            <strong>{t("알림 기준 시간대")}</strong>
          </span>
          <em>{t("자동 · 기기 시간대")}</em>
        </div>
      </section>
      <BottomNav go={go} role={role} />
    </main>
  );
}

function ProPage({
  subscription,
  userId,
  refresh,
  go,
  back,
  notify,
}: {
  subscription: Subscription;
  userId: string;
  refresh: () => Promise<void>;
  go: (s: Screen) => void;
  back: () => void;
  notify: (message: string) => void;
}) {
  const isPro = subscription.plan === "pro";
  const canBuy = purchasesAvailable();
  const [packages, setPackages] = useState<ProPackage[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!canBuy || isPro) return;
    let mounted = true;
    loadProPackages(userId)
      .then((list) => {
        if (!mounted) return;
        setPackages(list);
        setChosen(list[0]?.identifier ?? null);
      })
      .catch(() => {
        if (mounted) notify(t("구독 상품을 불러오지 못했어요. 잠시 후 다시 시도해주세요."));
      });
    return () => {
      mounted = false;
    };
  }, [canBuy, isPro, notify, userId]);
  // 결제·복원 뒤에는 서버가 RevenueCat에 직접 확인한 결과만 반영한다
  const run = async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (!(error as { userCancelled?: boolean }).userCancelled)
        notify(t("결제를 완료하지 못했어요. 잠시 후 다시 시도해주세요."));
      setBusy(false);
      return;
    }
    try {
      // 스토어 결제는 끝났다. 여기서 실패해도 "결제 실패"라고 하면 다시 결제하게 된다.
      await refresh();
      notify(done);
    } catch {
      notify(t("결제는 완료됐어요. 구독 상태는 잠시 후 반영돼요."));
    } finally {
      setBusy(false);
    }
  };
  const selected = packages.find((item) => item.identifier === chosen);
  return (
    <main className="screen form-screen pro-screen">
      <TopBar title="Roloo Pro" onBack={back} />
      <section className="screen-body pro-body">
        <div className="pro-hero">
          <span>✦</span>
          <h1>{isPro ? t("Roloo Pro 이용 중") : t("일정을 더 여유롭게")}</h1>
          <p>{isPro ? t("모든 Pro 기능이 활성화되어 있어요.") : t("친구와 비행시간을 더 편하게 관리하세요.")}</p>
        </div>
        <section className="pro-benefit-list">
          <p>{t("✓ 친구 무제한 등록 (무료 {0}명)", freeFriendLimit)}</p>
          <p>{t("✓ 이번 달 비행시간·진행률 통계")}</p>
          <p>{t("✓ 로스터 PDF 등록 무제한 (무료 2회)")}</p>
        </section>
        {isPro ? (
          <button className="button button-outline" onClick={back}>{t("계속 사용하기")}</button>
        ) : canBuy ? (
          <>
            <div className="pro-plans" role="radiogroup" aria-label={t("구독 상품")}>
              {packages.map((item) => (
                <button
                  key={item.identifier}
                  role="radio"
                  aria-checked={item.identifier === chosen}
                  className={item.identifier === chosen ? "selected" : ""}
                  onClick={() => setChosen(item.identifier)}
                >
                  <strong>
                    {item.packageType === "ANNUAL"
                      ? t("연 구독")
                      : item.packageType === "MONTHLY"
                        ? t("월 구독")
                        : item.product.title}
                  </strong>
                  <span>{item.product.priceString}</span>
                </button>
              ))}
            </div>
            <button
              className="button button-primary"
              disabled={!selected || busy}
              onClick={() =>
                selected &&
                run(() => purchasePro(userId, selected), t("Pro 구독을 시작했어요."))
              }
            >
              {busy ? t("처리 중…") : t("Pro 구독하기")}
            </button>
            <button
              className="button button-ghost"
              disabled={busy}
              onClick={() => run(() => restorePro(userId), t("구매 내역을 확인했어요."))}
            >
              {t("구매 복원")}
            </button>
            <p className="pro-footnote">
              {t("구독은 기간이 끝나기 24시간 전까지 해지하지 않으면 같은 금액으로 자동 갱신돼요. 해지는 App Store 계정 설정의 구독에서 할 수 있어요.")}
            </p>
            <p className="legal">
              <button onClick={() => go("terms")}>{t("이용약관")}</button> ·{" "}
              <button onClick={() => go("privacy")}>{t("개인정보처리방침")}</button>
            </p>
          </>
        ) : (
          <>
            <article className="pro-plan-card">
              <span>ROLOO PRO</span>
              <strong>{t("월 4,400원")}</strong>
              <small>{t("언제든 스토어에서 해지할 수 있어요")}</small>
            </article>
            <button
              className="button button-primary"
              onClick={() => notify(t("지금은 iOS 앱에서 구독할 수 있어요. 다른 기기는 준비 중이에요."))}
            >
              {t("Pro 구독하기")}
            </button>
          </>
        )}
      </section>
    </main>
  );
}

function BlockedListPage({
  blocked,
  back,
  unblock,
}: {
  blocked: BlockedUser[];
  back: () => void;
  unblock: (userId: string) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  return (
    <main className="screen form-screen">
      <TopBar title={t("차단 목록")} onBack={back} />
      <section className="screen-body detail-settings-body">
        <div className="setting-page-intro">
          <h1>{t("차단한 사용자")}</h1>
          <p>{t("차단한 사용자와는 일정이 공유되지 않고 친구로 다시 등록할 수 없어요.")}</p>
        </div>
        {blocked.length ? (
          <div className="blocked-list">
            {blocked.map((user) => (
              <article key={user.user_id}>
                <span className="avatar avatar-medium">{user.display_name.slice(0, 1)}</span>
                <span>
                  <strong>{user.display_name}</strong>
                  <small>{[user.airline, user.base_airport].filter(Boolean).join(" · ") || t("Roloo 사용자")}</small>
                </span>
                <button
                  disabled={busyId === user.user_id}
                  onClick={async () => {
                    setBusyId(user.user_id);
                    try { await unblock(user.user_id); } finally { setBusyId(null); }
                  }}
                >
                  {busyId === user.user_id ? t("처리 중") : t("차단 해제")}
                </button>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-card">{t("차단한 사용자가 없어요.")}</div>
        )}
      </section>
    </main>
  );
}

const timezoneOptions = [
  ["Asia/Qatar", t("도하"), "UTC+3"],
  ["Asia/Seoul", t("서울"), "UTC+9"],
  ["Europe/London", t("런던"), "UTC±0"],
  ["Europe/Paris", t("파리"), "UTC+1"],
  ["America/New_York", t("뉴욕"), "UTC-5"],
  ["Asia/Tokyo", t("도쿄"), "UTC+9"],
] as const;

function TimezonePage({
  value,
  back,
  save,
}: {
  value: string;
  back: () => void;
  save: (timezone: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState(value);
  const [busy, setBusy] = useState(false);
  return (
    <main className="screen form-screen">
      <TopBar title={t("일정 기준 시간대")} onBack={back} />
      <section className="screen-body detail-settings-body">
        <div className="setting-page-intro">
          <h1>{t("기준 도시를 선택하세요")}</h1>
          <p>{t("휴무 날짜와 일정의 기본 표시 기준으로 사용해요. 비행 출발·도착 시간은 각 공항 현지 시간을 그대로 유지합니다.")}</p>
        </div>
        <div className="choice-list">
          {timezoneOptions.map(([timezone, city, offset]) => (
            <button className={selected === timezone ? "selected" : ""} key={timezone} onClick={() => setSelected(timezone)}>
              <span><strong>{city}</strong><small>{timezone}</small></span>
              <em>{offset}</em>
              <b>{selected === timezone ? "✓" : ""}</b>
            </button>
          ))}
        </div>
        <button
          className="button button-primary"
          disabled={busy || selected === value}
          onClick={async () => {
            setBusy(true);
            try { await save(selected); } finally { setBusy(false); }
          }}
        >
          {busy ? t("저장 중") : t("시간대 저장")}
        </button>
      </section>
    </main>
  );
}

function AccessibilityPage({
  value,
  back,
  save,
}: {
  value: DisplayPreferences;
  back: () => void;
  save: (value: DisplayPreferences) => void;
}) {
  const update = <K extends keyof DisplayPreferences>(key: K, next: DisplayPreferences[K]) =>
    save({ ...value, [key]: next });
  return (
    <main className="screen form-screen">
      <TopBar title={t("화면 및 접근성")} onBack={back} />
      <section className="screen-body detail-settings-body">
        <div className="setting-page-intro">
          <h1>{t("편한 화면으로 조정하세요")}</h1>
          <p>{t("이 설정은 현재 기기에 저장돼요.")}</p>
        </div>
        <h2>언어 · Language</h2>
        <div className="segmented-control" role="group" aria-label="Language">
          <button className={lang === "ko" ? "active" : ""} onClick={() => lang !== "ko" && setLang("ko")}>한국어</button>
          <button className={lang === "en" ? "active" : ""} onClick={() => lang !== "en" && setLang("en")}>English</button>
        </div>
        <h2>{t("글자 크기")}</h2>
        <div className="segmented-control" role="group" aria-label={t("글자 크기")}>
          <button className={value.textSize === "normal" ? "active" : ""} onClick={() => update("textSize", "normal")}>{t("기본")}</button>
          <button className={value.textSize === "large" ? "active" : ""} onClick={() => update("textSize", "large")}>{t("크게")}</button>
        </div>
        <div className="setting-card grouped accessibility-options">
          <div className="setting-row">
            <span><strong>{t("고대비 표시")}</strong><small>{t("글자와 테두리를 더 선명하게 표시")}</small></span>
            <Toggle label={t("고대비 표시")} on={value.highContrast} setOn={(next) => update("highContrast", next)} />
          </div>
          <div className="setting-row">
            <span><strong>{t("움직임 줄이기")}</strong><small>{t("화면 전환과 애니메이션 최소화")}</small></span>
            <Toggle label={t("움직임 줄이기")} on={value.reduceMotion} setOn={(next) => update("reduceMotion", next)} />
          </div>
        </div>
      </section>
    </main>
  );
}

function InformationPage({
  kind,
  back,
}: {
  kind: "terms" | "privacy";
  back: () => void;
}) {
  const privacy = kind === "privacy";
  return (
    <main className="screen form-screen info-document-screen">
      <TopBar title={privacy ? t("개인정보처리방침") : t("이용약관")} onBack={back} />
      <article className="screen-body info-document">
        <p className="document-date">{t("시행일: 2026년 8월 8일")}</p>
        <h1>{privacy ? t("Roloo 개인정보처리방침") : t("Roloo 이용약관")}</h1>
        {privacy ? (
          <>
            <h2>{t("1. 처리하는 정보")}</h2><p>{t("계정 식별정보, 표시 이름, 항공사·베이스 공항, 일정 및 친구 연결 정보를 서비스 제공에 필요한 범위에서 처리합니다.")}</p>
            <h2>{t("2. 로스터 PDF")}</h2><p>{t("원본 PDF는 사용자의 브라우저 안에서만 읽고 서버로 전송하지 않습니다. 사용자가 확인하고 등록한 최소 일정 데이터만 저장합니다.")}</p>
            <h2>{t("3. 친구 공유")}</h2><p>{t("친구에게는 비행 여부, 출발·도착 공항과 시각, 휴무·교육 등 허용된 일정만 공유합니다. 기종, 호텔명, 개인 메모는 공유하지 않습니다.")}</p>
            <h2>{t("4. 결제 정보")}</h2><p>{t("구독 결제는 Google Play, Apple 및 RevenueCat이 처리하며 Roloo는 카드번호를 직접 저장하지 않습니다. 구독 상태와 만료일만 저장할 수 있습니다.")}</p>
            <h2>{t("5. 보관 및 삭제")}</h2><p>{t("계정 삭제 요청 시 공유를 즉시 중단하고 복구 기간 이후 계정과 저장 데이터를 삭제합니다. 법령상 보관 의무가 있는 정보는 해당 기간 동안 분리 보관할 수 있습니다.")}</p>
            <h2>{t("6. 문의")}</h2><p>{t("개인정보 관련 문의는 jhjdev1115@gmail.com으로 보내주세요.")}</p>
          </>
        ) : (
          <>
            <h2>{t("1. 서비스 목적")}</h2><p>{t("Roloo는 승무원 일정 등록, 로스터 분석, 친구 간 일정 공유와 알림 기능을 제공합니다.")}</p>
            <h2>{t("2. 사용자 책임")}</h2><p>{t("사용자는 업로드하거나 입력하는 로스터와 일정 정보를 이용할 권한이 있어야 하며, 회사 규정과 비밀유지 의무를 준수해야 합니다.")}</p>
            <h2>{t("3. 일정 정보")}</h2><p>{t("자동 분석 결과와 항공편 정보에는 오류가 있을 수 있으므로 실제 근무 전 공식 로스터와 항공사 안내를 확인해야 합니다.")}</p>
            <h2>{t("4. Pro 구독")}</h2><p>{t("Pro 기능은 스토어에 표시된 기간과 가격으로 자동 갱신될 수 있습니다. 해지하더라도 현재 결제 기간까지 이용할 수 있으며 환불은 각 스토어 정책을 따릅니다.")}</p>
            <h2>{t("5. 금지 행위")}</h2><p>{t("타인의 계정·초대 코드 무단 사용, 서비스 방해, 불법 정보 저장 및 다른 사용자의 개인정보 침해를 금지합니다.")}</p>
            <h2>{t("6. 계정 종료")}</h2><p>{t("사용자는 설정에서 계정 삭제를 요청할 수 있습니다. 중대한 약관 위반이나 서비스 악용이 확인되면 이용이 제한될 수 있습니다.")}</p>
          </>
        )}
      </article>
    </main>
  );
}

function HelpPage({ back }: { back: () => void }) {
  return (
    <main className="screen form-screen">
      <TopBar title={t("도움말 및 문의")} onBack={back} />
      <section className="screen-body detail-settings-body help-body">
        <div className="setting-page-intro"><h1>{t("무엇을 도와드릴까요?")}</h1><p>{t("자주 묻는 내용을 확인하거나 이메일로 문의할 수 있어요.")}</p></div>
        <details><summary>{t("PDF가 분석되지 않아요")}</summary><p>{t("텍스트가 포함된 원본 로스터 PDF를 선택해 주세요. 이미지로만 된 PDF는 일부 항목을 인식하지 못할 수 있습니다.")}</p></details>
        <details><summary>{t("친구 일정이 갱신되지 않아요")}</summary><p>{t("화면을 다시 열거나 새로고침해 주세요. 차단 여부와 친구 연결 상태도 확인해 주세요.")}</p></details>
        <details><summary>{t("알림이 오지 않아요")}</summary><p>{t("설정의 알림 항목과 휴대폰 브라우저 또는 앱의 알림 권한이 모두 켜져 있어야 합니다.")}</p></details>
        <details><summary>{t("구독을 복원하고 싶어요")}</summary><p>{t("스토어 결제가 연결된 앱 버전에서는 Pro 화면의 구매 복원 기능으로 동일한 Google 또는 Apple 계정의 구독을 복원할 수 있습니다.")}</p></details>
        <a className="button button-primary support-link" href={`mailto:jhjdev1115@gmail.com?subject=Roloo%20${lang === "en" ? "support" : "문의"}`}>{t("이메일 문의하기")}</a>
        <small className="support-email">jhjdev1115@gmail.com</small>
      </section>
    </main>
  );
}

function AboutPage({ back, notify }: { back: () => void; notify: (message: string) => void }) {
  return (
    <main className="screen form-screen">
      <TopBar title={t("앱 정보")} onBack={back} />
      <section className="screen-body detail-settings-body about-body">
        <Logo />
        <h1>{t("버전 1.0.0")}</h1>
        <p>{t("승무원과 친구의 일정을 안전하고 간편하게 공유하는 캘린더입니다.")}</p>
        <button className="button button-outline" onClick={() => notify(t("현재 최신 버전을 사용하고 있어요."))}>{t("업데이트 확인")}</button>
        <small>© 2026 Roloo</small>
      </section>
    </main>
  );
}

function Settings({
  profile,
  partner,
  subscription,
  blockedCount,
  go,
  logout,
}: {
  profile: Profile;
  partner: PartnerState;
  subscription: Subscription;
  blockedCount: number;
  go: (s: Screen) => void;
  logout: () => void;
}) {
  const section = (
    title: string,
    rows: {
      label: string;
      value?: string;
      action?: () => void;
    }[],
  ) => (
    <section className="settings-section">
      <h2>{title}</h2>
      <div className="settings-list">
        {rows.map((row) => (
          <button key={row.label} onClick={row.action}>
            <strong>{row.label}</strong>
            {row.value && <em>{row.value}</em>}
            <b>›</b>
          </button>
        ))}
      </div>
    </section>
  );
  return (
    <main className="screen form-screen settings-screen">
      <TopBar title={t("설정")} onBack={() => go("home")} />
      <section className="screen-body settings-page-body">
        <article className="profile-summary">
          <div className="avatar avatar-large">
            {profile.display_name.slice(0, 1)}
          </div>
          <span>
            <strong>{profile.display_name}</strong>
            <small>
              {profile.role === "crew"
                ? `${profile.airline} · ${profile.base_airport}`
                : profile.schedule_tz}
            </small>
          </span>
          <button onClick={() => go("profile")}>{t("프로필 수정")}</button>
        </article>
        {section(t("구독"), [
          {
            label: "Roloo Pro",
            value: subscription.plan === "pro" ? t("이용 중") : t("무료 플랜"),
            action: () => go("pro"),
          },
        ])}
        {section(t("친구"), [
          {
            label: t("친구 관리"),
            value: partner.friends.length
              ? `${partner.friends.length}${subscription.plan === "pro" ? t("명 등록됨") : t("/{0}명", freeFriendLimit)}`
              : t("등록된 친구 없음"),
            action: () => go("link"),
          },
          { label: t("차단 목록"), value: t("{0}명", blockedCount), action: () => go("blocked") },
        ])}
        {section(t("앱 설정"), [
          { label: t("알림 설정"), action: () => go("notifications") },
          { label: t("일정 기준 시간대"), value: profile.schedule_tz, action: () => go("timezone") },
          { label: "언어 · Language", value: lang === "en" ? "English" : "한국어", action: () => go("accessibility") },
          { label: t("화면 및 접근성"), action: () => go("accessibility") },
        ])}
        {section(t("정보 및 지원"), [
          { label: t("이용약관"), action: () => go("terms") },
          { label: t("개인정보처리방침"), action: () => go("privacy") },
          { label: t("도움말 및 문의"), action: () => go("help") },
          { label: t("앱 버전"), value: "1.0.0", action: () => go("about") },
        ])}
        <button className="logout-button" onClick={logout}>
          {t("로그아웃")}
        </button>
        <button className="delete-row" onClick={() => go("delete")}>
          <span>♲</span>
          <span>
            <strong>{t("계정 삭제")}</strong>
            <small>{t("계정과 저장된 데이터를 삭제합니다")}</small>
          </span>
          <b>›</b>
        </button>
      </section>
      <BottomNav go={go} role={profile.role ?? "crew"} />
    </main>
  );
}

function AccountDelete({
  back,
  done,
}: {
  back: () => void;
  done: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = confirm.trim() === t("계정 삭제") && checked;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await done();
    } catch (cause) {
      setError(authMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="screen form-screen delete-screen">
      <TopBar title={t("계정 삭제")} onBack={back} close />
      <section className="screen-body delete-body">
        <div className="delete-shield">▣</div>
        <div className="page-intro centered">
          <h1>{t("정말 계정을 삭제할까요?")}</h1>
          <p>
            {t("본인 확인 후 계정과 저장된 데이터가")}
            <br />
            {t("즉시 영구 삭제되며 복구할 수 없어요")}
          </p>
        </div>
        <div className="danger-info">
          <p>{t("✓ 모든 친구 연결이 즉시 해제돼요")}</p>
          <p>{t("✓ 초대 코드와 예약 알림이 취소돼요")}</p>
          <p>{t("✓ 프로필과 모든 일정이 완전히 삭제돼요")}</p>
        </div>
        <div className="backup-info">
          <span>☁</span>
          <span>
            <strong>{t("백업 데이터 안내")}</strong>
            <small>
              {t("결제 사업자가 법령에 따라 보관하는 거래 기록은 제외될 수 있어요")}
            </small>
          </span>
        </div>
        <label className="field-label">
          {t("확인을 위해 ‘계정 삭제’를 입력하세요")}
          <input
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={t("계정 삭제")}
          />
        </label>
        <label className="check-line">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          <span>{t("위 내용을 확인했어요")}</span>
        </label>
        {error && <p className="auth-message" role="alert">{error}</p>}
        <button
          className="button button-danger"
          disabled={!enabled || busy}
          onClick={submit}
        >
          {busy ? t("삭제 중…") : t("계정 영구 삭제")}
        </button>
        <button className="button button-ghost" onClick={back}>
          {t("취소")}
        </button>
      </section>
    </main>
  );
}

const subscribeNothing = () => () => {};

export default function Home() {
  const [screen, setScreen] = useState<Screen>("onboarding");
  const [friendReturnScreen, setFriendReturnScreen] =
    useState<"calendar" | "settings">("calendar");
  const [proReturnScreen, setProReturnScreen] = useState<Screen>("settings");
  const [ready, setReady] = useState(false);
  const [bootAttempt, setBootAttempt] = useState(0);
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authRequired, setAuthRequired] = useState(false);
  const [role, setRole] = useState<Role>("crew");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [duties, setDuties] = useState<Duty[]>([]);
  const [partner, setPartner] = useState<PartnerState>({
    invite: null,
    friends: [],
    friendDuties: [],
  });
  const [blockedUsers, setBlockedUsers] = useState<BlockedUser[]>([]);
  const [displayPreferences, setDisplayPreferences] =
    useState<DisplayPreferences>(() => {
      if (typeof window === "undefined") return defaultDisplayPreferences;
      try {
        const stored = window.localStorage.getItem("crewsync-display-preferences");
        return stored
          ? { ...defaultDisplayPreferences, ...JSON.parse(stored) }
          : defaultDisplayPreferences;
      } catch {
        return defaultDisplayPreferences;
      }
    });
  const [notifications, setNotifications] =
    useState<NotificationState>(defaultNotifications);
  const [subscription, setSubscription] = useState<Subscription>({
    plan: "free",
    status: "active",
    provider: null,
    productId: null,
    currentPeriodEnd: null,
  });
  const [freeRosterImportsLeft, setFreeRosterImportsLeft] = useState(2);
  // sync=true는 결제·복원 직후: 서버가 RevenueCat에 다시 확인한다
  const refreshSubscription = useCallback(async (sync = true) => {
    const data = await requestJson<SubscriptionSummary>("/api/subscription", {
      method: sync ? "POST" : "GET",
    });
    setSubscription(data.subscription);
    setFreeRosterImportsLeft(data.freeRosterImportsLeft);
  }, []);
  const [currentMonth, setCurrentMonth] = useState(monthKey());
  const [selectedDate, setSelectedDate] = useState(todayKey());
  const [selectedCity, setSelectedCity] = useState("");
  const [loadingDuties, setLoadingDuties] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef(0);
  const notify = useCallback((message: string) => {
    setToast(message);
    // 앞선 안내의 타이머가 새 안내를 일찍 지우지 않게 한다
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);
  // 저장·삭제·초대 같은 요청이 서버에서 거절되면 이유를 보여준다. 안 그러면 버튼이 고장 난 것처럼 보인다.
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      if (!(event.reason instanceof ApiRequestError)) return;
      event.preventDefault();
      notify(event.reason.message);
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, [notify]);
  const primaryFriendKey = profile?.user_id
    ? `crewsync-primary-friend:${profile.user_id}`
    : null;
  const hydrated = useSyncExternalStore(
    subscribeNothing,
    () => true,
    () => false,
  );
  const primaryFriendId = useSyncExternalStore(
    subscribePrimaryFriend,
    () => (primaryFriendKey ? window.localStorage.getItem(primaryFriendKey) : null),
    () => null,
  );
  useEffect(() => {
    if (!primaryFriendKey || partner.friends.length === 0) return;
    if (
      primaryFriendId &&
      partner.friends.some((friend) => friend.user_id === primaryFriendId)
    ) {
      return;
    }
    savePrimaryFriend(primaryFriendKey, partner.friends[0].user_id);
  }, [partner.friends, primaryFriendId, primaryFriendKey]);
  const selectPrimaryFriend = useCallback(
    (friendId: string) => {
      if (!partner.friends.some((friend) => friend.user_id === friendId)) return;
      if (primaryFriendKey) savePrimaryFriend(primaryFriendKey, friendId);
      const friend = partner.friends.find((item) => item.user_id === friendId);
      notify(t("{0}님을 메인 시간표로 설정했어요.", friend?.display_name ?? t("선택한 친구")));
    },
    [notify, partner.friends, primaryFriendKey],
  );
  const go = useCallback((next: Screen) => {
    if (next === "link") {
      setFriendReturnScreen(screen === "settings" ? "settings" : "calendar");
    }
    // 홈의 "다음 출근"은 이번 달 일정 기준이라 달을 되돌린다
    if (next === "home") setCurrentMonth(monthKey());
    if (next === "pro" && screen !== "pro") {
      setProReturnScreen(screen);
    }
    setScreen(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [screen]);
  useEffect(() => {
    if (!isNativeApp()) return;

    const listener = App.addListener("backButton", () => {
      setScreen((current) => {
        switch (current) {
          case "home":
          case "onboarding":
            void App.exitApp();
            return current;
          case "calendar":
            // 홈의 "다음 출근"은 이번 달 기준이다. go()를 거치지 않으니 여기서 달을 되돌린다.
            queueMicrotask(() => setCurrentMonth(monthKey()));
            return "home";
          case "role":
            return "onboarding";
          case "profile":
            return profile?.role ? "settings" : "role";
          case "duty":
          case "roster":
          case "logbook":
            return "calendar";
          case "quick":
            return "duty";
          case "link":
            return friendReturnScreen;
          case "pro":
            return proReturnScreen;
          case "terms":
          case "privacy":
            return profile?.role ? "settings" : "onboarding";
          case "notifications":
          case "blocked":
          case "timezone":
          case "accessibility":
          case "help":
          case "about":
          case "delete":
            return "settings";
          case "settings":
          case "community":
            return "home";
          case "city":
            return "community";
        }
      });
      window.scrollTo({ top: 0, behavior: "auto" });
    });

    return () => {
      void listener.then((handle) => handle.remove());
    };
  }, [friendReturnScreen, proReturnScreen, profile?.role]);
  const latestMonthRequest = useRef("");
  const loadMonth = useCallback(
    async (month: string, options: { silent?: boolean } = {}) => {
      if (!options.silent) setLoadingDuties(true);
      latestMonthRequest.current = month;
      try {
        const data = await requestJson<{ duties: Duty[] }>(
          `/api/duties?month=${month}`,
        );
        // 달을 넘긴 뒤 늦게 도착한 이전 달 응답이 화면을 덮어쓰지 않게 한다
        if (latestMonthRequest.current !== month) return;
        setDuties(data.duties.map((d) => ({ ...d, source: "mine" })));
      } catch (error) {
        if (!options.silent)
          notify(
            error instanceof Error ? error.message : t("일정을 불러오지 못했어요."),
          );
      } finally {
        if (!options.silent) setLoadingDuties(false);
      }
    },
    [notify],
  );
  const loadPartner = useCallback(async (options: { silent?: boolean } = {}) => {
    try {
      const data = await requestJson<PartnerState>(`/api/invites?month=${currentMonth}`);
      setPartner({
        ...data,
        friends: data.friends ?? [],
        friendDuties: (data.friendDuties ?? []).map((d) => ({
          ...d,
          source: "partner",
        })),
      });
    } catch (error) {
      if (!options.silent)
        notify(
          error instanceof Error
            ? error.message
            : t("친구 정보를 불러오지 못했어요."),
        );
    }
  }, [currentMonth, notify]);
  const loadBlockedUsers = useCallback(async () => {
    const data = await requestJson<{ blocked: BlockedUser[] }>("/api/blocks");
    setBlockedUsers(data.blocked ?? []);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dataset.textSize = displayPreferences.textSize;
    root.dataset.highContrast = String(displayPreferences.highContrast);
    root.dataset.reduceMotion = String(displayPreferences.reduceMotion);
    window.localStorage.setItem(
      "crewsync-display-preferences",
      JSON.stringify(displayPreferences),
    );
  }, [displayPreferences]);

  useEffect(() => {
    // E2E 테스트 전용: localhost + 테스트가 심은 플래그일 때만 Firebase 로그인을 건너뜀.
    // 서버(_lib.ts)도 localhost의 토큰 없는 요청을 local-development-user로 처리함.
    if (
      ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
      window.localStorage.getItem("crewsync-e2e-auth") === "1"
    ) {
      const timer = window.setTimeout(() => {
        setAuthUser({ uid: "local-development-user" } as User);
        setAuthRequired(false);
        setAuthReady(true);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return onAuthStateChanged(firebaseAuth, (user) => {
      setAuthUser(user);
      setAuthRequired(!user);
      setReady(!user);
      setAuthReady(true);
    });
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (!authUser) return;
    let mounted = true;
    let failed = false;
    (async () => {
      try {
        const [profileData, notificationData, partnerData, subscriptionData, blockedData] = await Promise.all([
          requestJson<{ profile: Profile }>("/api/profile"),
          requestJson<{ settings: NotificationState }>("/api/notifications"),
          requestJson<PartnerState>(`/api/invites?month=${monthKey()}`),
          requestJson<SubscriptionSummary>("/api/subscription"),
          requestJson<{ blocked: BlockedUser[] }>("/api/blocks"),
        ]);
        if (!mounted) return;
        setAuthRequired(false);
        setProfile(profileData.profile);
        if (profileData.profile.role) {
          setRole(profileData.profile.role);
          setScreen("home");
        }
        setNotifications(notificationData.settings ?? defaultNotifications);
        setSubscription(subscriptionData.subscription);
        setFreeRosterImportsLeft(subscriptionData.freeRosterImportsLeft);
        setBlockedUsers(blockedData.blocked ?? []);
        setPartner({
          ...partnerData,
          friends: partnerData.friends ?? [],
          friendDuties: (partnerData.friendDuties ?? []).map((d) => ({
            ...d,
            source: "partner",
          })),
        });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 401) {
          if (mounted) setAuthRequired(true);
        } else {
          // 프로필을 못 받은 채 진행하면 기존 사용자가 가입 화면으로 떨어져 이름과 역할을 덮어쓸 수 있다. 다시 시도한다.
          failed = true;
          window.setTimeout(() => {
            if (mounted) setBootAttempt((count) => count + 1);
          }, 4000);
        }
      } finally {
        if (mounted && !failed) setReady(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [authReady, authUser, bootAttempt]);
  useEffect(() => {
    if (!ready || !profile?.role) return;
    const timer = window.setTimeout(() => {
      void Promise.all([loadMonth(currentMonth), loadPartner()]);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [currentMonth, loadMonth, loadPartner, profile?.role, ready]);

  useEffect(() => {
    if (!ready || authRequired || !profile?.role) return;
    let active = true;
    const sync = () => {
      if (!active || document.visibilityState === "hidden") return;
      void Promise.all([
        loadMonth(currentMonth, { silent: true }),
        loadPartner({ silent: true }),
      ]);
    };
    const interval = window.setInterval(sync, 10_000);
    const onFocus = () => sync();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") sync();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [authRequired, currentMonth, loadMonth, loadPartner, profile?.role, ready]);

  useEffect(() => {
    if (!ready || authRequired || !profile?.role) return;
    if (!("Notification" in window) || Notification.permission !== "granted")
      return;
    const dispatch = () => {
      void requestJson("/api/push/dispatch", { method: "POST" }).catch(() => {});
    };
    const first = window.setTimeout(dispatch, 2500);
    const interval = window.setInterval(dispatch, 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [authRequired, profile?.role, ready]);

  const mustVerify = profile?.role === "crew" && !profile.verified;
  const saveProfile = async (name: string, timezone: string, code: string) => {
    try {
      let inviteError: unknown;
      if (code) {
        // 코드를 이미 쓴 뒤 다시 시도한 경우에도 프로필 저장은 이어서 해본다
        await requestJson("/api/invites", {
          method: "POST",
          body: JSON.stringify({ action: "accept", code }),
        }).catch((error) => {
          inviteError = error;
        });
      }
      const data = await requestJson<{ profile: Profile }>("/api/profile", {
        method: "PUT",
        body: JSON.stringify({ displayName: name, role, scheduleTz: timezone }),
      }).catch((error) => {
        throw inviteError ?? error;
      });
      setProfile(data.profile);
      if (code) await loadPartner({ silent: true });
      notify(t("프로필을 저장했어요."));
      go("home");
    } catch (error) {
      notify(error instanceof Error ? error.message : t("프로필을 저장하지 못했어요."));
    }
  };
  const saveDuty = async (payload: DutyPayload, again: boolean) => {
    await requestJson("/api/duties", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await loadMonth(currentMonth);
    notify(t("일정을 안전하게 저장했어요."));
    if (!again) go("calendar");
  };
  const removeDuty = async (id: string) => {
    if (!window.confirm(t("이 일정을 삭제할까요?"))) return;
    await requestJson(`/api/duties/${id}`, { method: "DELETE" });
    await loadMonth(currentMonth);
    notify(t("일정을 삭제했어요."));
  };
  const resetMonth = async () => {
    const data = await requestJson<{ deleted: number }>(
      `/api/duties?month=${currentMonth}`,
      { method: "DELETE" },
    );
    await loadMonth(currentMonth);
    notify(t("{0}개의 일정을 초기화했어요.", data.deleted));
    go("calendar");
  };
  const importRoster = async (items: RosterItem[]) => {
    const data = await requestJson<{
      imported: number;
      skipped: number;
      duplicates: number;
      incomplete: number;
      month: string;
    }>("/api/roster/import", {
      method: "POST",
      body: JSON.stringify({ items }),
    });
    const first = items[0]?.startDate || items[0]?.startAt?.slice(0, 10);
    const targetMonth = data.month || first?.slice(0, 7) || currentMonth;
    if (targetMonth !== currentMonth) setCurrentMonth(targetMonth);
    await loadMonth(targetMonth);
    await refreshSubscription(false).catch(() => undefined);
    if (mustVerify) {
      const fresh = await requestJson<{ profile: Profile }>("/api/profile");
      setProfile(fresh.profile);
      if (!fresh.profile.verified) {
        notify(
          t("인증되지 않았어요. 비행이 3편 이상 든 본인 로스터인지 확인해 주세요."),
        );
        return;
      }
    }
    const result = [t("{0}개 등록", data.imported)];
    if (data.duplicates) result.push(t("중복 {0}개 제외", data.duplicates));
    if (data.incomplete) result.push(t("시작 정보 없음 {0}개 제외", data.incomplete));
    notify(result.join(" · "));
    go("calendar");
  };
  const changeMonth = (delta: number) => {
    if (delta === 0) {
      setCurrentMonth(monthKey());
      return;
    }
    const [y, m] = currentMonth.split("-").map(Number);
    const date = new Date(y, m - 1 + delta, 1);
    setCurrentMonth(monthKey(date));
  };
  const createInvite = async () => {
    const data = await requestJson<{ code: string; expiresAt: string }>(
      "/api/invites",
      { method: "POST", body: JSON.stringify({ action: "create" }) },
    );
    await loadPartner();
    notify(t("새 초대 코드를 만들었어요."));
    return data;
  };
  const acceptInvite = async (code: string) => {
    await requestJson("/api/invites", {
      method: "POST",
      body: JSON.stringify({ action: "accept", code }),
    });
    await loadPartner();
    notify(t("친구 등록을 완료했어요."));
  };
  const removeFriend = async (friendId: string) => {
    await requestJson("/api/invites", {
      method: "POST",
      body: JSON.stringify({ action: "remove", friendId }),
    });
    await loadPartner();
    notify(t("친구를 삭제했어요."));
  };
  const blockFriend = async (friendId: string) => {
    await requestJson("/api/blocks", {
      method: "POST",
      body: JSON.stringify({ userId: friendId }),
    });
    await Promise.all([loadPartner(), loadBlockedUsers()]);
    notify(t("사용자를 차단했어요."));
  };
  const unblockUser = async (userId: string) => {
    await requestJson(`/api/blocks?userId=${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
    await loadBlockedUsers();
    notify(t("차단을 해제했어요."));
  };
  const saveTimezone = async (timezone: string) => {
    if (!profile?.role) return;
    const data = await requestJson<{ profile: Profile }>("/api/profile", {
      method: "PUT",
      body: JSON.stringify({
        displayName: profile.display_name,
        role: profile.role,
        scheduleTz: timezone,
      }),
    });
    setProfile(data.profile);
    notify(t("일정 기준 시간대를 저장했어요."));
    go("settings");
  };
  const saveNotifications = async (value: NotificationState) => {
    const data = await requestJson<{ settings: NotificationState }>(
      "/api/notifications",
      { method: "PUT", body: JSON.stringify(value) },
    );
    setNotifications(data.settings);
  };
  const deleteAccount = async () => {
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser) throw new Error(t("로그인이 필요합니다."));
    const credential = await reauthenticate(currentUser, () =>
      window.prompt(t("계정을 삭제하려면 비밀번호를 다시 입력해주세요.")),
    );
    await requestJson("/api/account", { method: "DELETE" });
    await deleteUser(credential.user);
    setProfile(null);
    setDuties([]);
    setPartner({ invite: null, friends: [], friendDuties: [] });
    setScreen("onboarding");
    notify(t("Roloo 계정과 저장된 데이터가 삭제되었습니다."));
  };
  const logout = () => {
    void signOutEverywhere();
    setProfile(null);
    setDuties([]);
    setPartner({ invite: null, friends: [], friendDuties: [] });
    setScreen("onboarding");
  };

  if (!ready)
    return (
      <div className="site-shell">
        <div className="app-frame">
          <LoadingScreen showText={hydrated} retrying={bootAttempt > 0} />
        </div>
      </div>
    );
  if (authRequired && (screen === "terms" || screen === "privacy"))
    return (
      <div className="site-shell">
        <div className="app-frame">
          <InformationPage kind={screen} back={() => setScreen("onboarding")} />
        </div>
      </div>
    );
  if (authRequired)
    return (
      <div className="site-shell">
        <div className="app-frame">
          <LoginScreen
            onTerms={() => setScreen("terms")}
            onPrivacy={() => setScreen("privacy")}
          />
        </div>
      </div>
    );
  const safeProfile = profile ?? {
    user_id: "",
    email: "",
    display_name: "",
    role: null,
    airline: null,
    base_airport: null,
    schedule_tz: role === "crew" ? "Asia/Qatar" : "Asia/Seoul",
    deletion_requested_at: null,
  };
  const effectivePrimaryFriendId =
    partner.friends.find((friend) => friend.user_id === primaryFriendId)?.user_id ??
    partner.friends[0]?.user_id ??
    null;
  const renderScreen = () => {
    // 인증 전 승무원은 로스터 등록과 계정 관리 화면만 쓸 수 있다
    if (mustVerify && !openBeforeVerified.has(screen))
      return (
        <RosterImport
          verifying
          chooseRole={() => go("role")}
          back={() => go("settings")}
          importItems={importRoster}
          freeLeft={null}
          goPro={() => go("pro")}
        />
      );
    switch (screen) {
      case "onboarding":
        return (
          <Onboarding
            onContinue={() => go("role")}
            onTerms={() => go("terms")}
            onPrivacy={() => go("privacy")}
          />
        );
      case "role":
        return (
          <RoleSelection
            role={role}
            setRole={setRole}
            next={() => go("profile")}
            back={() => {
              // 인증 화면에서 역할을 다시 고르러 왔다가 그냥 돌아가면 원래 역할로 되돌린다
              if (safeProfile.role) setRole(safeProfile.role);
              go(safeProfile.role ? "home" : "onboarding");
            }}
          />
        );
      case "profile":
        return (
          <ProfileSetup
            role={role}
            initialName={safeProfile.display_name}
            needsCode={
              role === "partner" &&
              safeProfile.role !== "partner" &&
              !partner.friends.some((friend) => friend.role === "crew")
            }
            next={saveProfile}
            back={() => {
              if (safeProfile.role) setRole(safeProfile.role);
              go(safeProfile.role ? "settings" : "role");
            }}
          />
        );
      case "home":
        return (
          <NextDutyHome
            role={role}
            duties={duties}
            partner={partner}
            loading={loadingDuties}
            go={go}
            selectDate={setSelectedDate}
            primaryFriendId={effectivePrimaryFriendId}
          />
        );
      case "community":
        return (
          <Community
            role={role}
            go={go}
            openCity={(code) => {
              setSelectedCity(code);
              go("city");
            }}
            notify={notify}
          />
        );
      case "logbook":
        return (
          <FlightLog
            baseAirport={safeProfile.base_airport}
            go={go}
            back={() => go("calendar")}
            notify={notify}
          />
        );
      case "city":
        return (
          <CityReviews
            code={selectedCity}
            role={role}
            back={() => go("community")}
            goRoster={() => go("roster")}
            notify={notify}
          />
        );
      case "calendar":
        return (
          <CalendarHome
            role={role}
            duties={duties}
            partner={partner}
            month={currentMonth}
            loading={loadingDuties}
            go={go}
            selectedDate={selectedDate}
            remove={removeDuty}
            selectDate={setSelectedDate}
            changeMonth={changeMonth}
            toast={notify}
            subscription={subscription}
            primaryFriendId={effectivePrimaryFriendId}
          />
        );
      case "duty":
        return (
          <DutyForm
            role={role}
            selectedDate={selectedDate}
            back={() => go("calendar")}
            quick={() => go("quick")}
            save={saveDuty}
          />
        );
      case "quick":
        return (
          <QuickEntry
            month={currentMonth}
            duties={duties}
            back={() => go("duty")}
            create={() => go("duty")}
            roster={() => go("roster")}
            reset={resetMonth}
          />
        );
      case "roster":
        return (
          <RosterImport
            back={() => go("calendar")}
            importItems={importRoster}
            freeLeft={subscription.plan === "pro" ? null : freeRosterImportsLeft}
            goPro={() => go("pro")}
          />
        );
      case "link":
        return (
          <FriendPage
            role={role}
            duties={duties}
            partner={partner}
            subscription={subscription}
            primaryFriendId={effectivePrimaryFriendId}
            setPrimaryFriend={selectPrimaryFriend}
            month={currentMonth}
            go={go}
            back={() => go(friendReturnScreen)}
            createInvite={createInvite}
            acceptInvite={acceptInvite}
            removeFriend={removeFriend}
            blockFriend={blockFriend}
            changeMonth={changeMonth}
            toast={notify}
          />
        );
      case "pro":
        return (
          <ProPage
            subscription={subscription}
            userId={safeProfile.user_id}
            refresh={refreshSubscription}
            go={go}
            back={() => go(proReturnScreen)}
            notify={notify}
          />
        );
      case "notifications":
        return (
          <NotificationSettings
            role={role}
            value={notifications}
            go={go}
            save={saveNotifications}
          />
        );
      case "blocked":
        return <BlockedListPage blocked={blockedUsers} back={() => go("settings")} unblock={unblockUser} />;
      case "timezone":
        return <TimezonePage value={safeProfile.schedule_tz} back={() => go("settings")} save={saveTimezone} />;
      case "accessibility":
        return <AccessibilityPage value={displayPreferences} back={() => go("settings")} save={setDisplayPreferences} />;
      case "terms":
        return <InformationPage kind="terms" back={() => go(safeProfile.role ? "settings" : "onboarding")} />;
      case "privacy":
        return <InformationPage kind="privacy" back={() => go(safeProfile.role ? "settings" : "onboarding")} />;
      case "help":
        return <HelpPage back={() => go("settings")} />;
      case "about":
        return <AboutPage back={() => go("settings")} notify={notify} />;
      case "settings":
        return (
          <Settings
            profile={safeProfile}
            partner={partner}
            subscription={subscription}
            blockedCount={blockedUsers.length}
            go={go}
            logout={logout}
          />
        );
      case "delete":
        return (
          <AccountDelete back={() => go("settings")} done={deleteAccount} />
        );
    }
  };
  return (
    <div className="site-shell">
      <aside className="desktop-context">
        <Logo compact />
        <h2>
          {t("서로의 일정을,")}
          <br />{t("더 가깝게.")}
        </h2>
        <p>
          {t("실시간으로 저장되는")}
          <br />
          {t("안전한 승무원 스케줄 캘린더")}
        </p>
        <div className="desktop-badges">
          <span>{t("영구 저장")}</span>
          <span>{t("친구 시간표 공유")}</span>
          <span>{t("사용자별 보호")}</span>
        </div>
      </aside>
      <div className="app-frame">
        {renderScreen()}
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}
