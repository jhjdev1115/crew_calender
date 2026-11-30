import { en } from "./i18n-en";

export type Lang = "ko" | "en";

const STORAGE_KEY = "crewsync-lang";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function initialLang(): Lang {
  // 서버 렌더링과 저장소를 못 쓰는 환경은 한국어
  if (typeof window === "undefined") return "ko";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "ko" || stored === "en") return stored;
  } catch {}
  return navigator.language.toLowerCase().startsWith("ko") ? "ko" : "en";
}

// 언어는 페이지를 불러올 때 한 번 정한다. 바꾸면 새로고침하므로 모듈 상수에서도 t()를 쓸 수 있다.
export const lang: Lang = initialLang();
export const locale = lang === "en" ? "en-GB" : "ko-KR";

export function setLang(next: Lang) {
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {}
  window.location.reload();
}

// 한국어 원문이 키다. 번역이 없으면 한국어를 그대로 보여준다.
// {0} 은 값, {0:mon} 은 월 숫자를 영어 월 이름으로, {0#day|days} 는 "1 day" / "3 days" 로 바꾼다.
export function t(key: string, ...args: (string | number | null | undefined)[]): string {
  const template = lang === "en" ? (en[key] ?? key) : key;
  return template
    .replace(/\{(\d+)#([^|}]*)\|([^}]*)\}/g, (_, index, one, many) => {
      const value = args[Number(index)];
      return `${value} ${Number(value) === 1 ? one : many}`;
    })
    .replace(/\{(\d+)(:mon)?\}/g, (_, index, month) => {
      const value = args[Number(index)];
      return month ? (MONTHS[Number(value) - 1] ?? String(value)) : String(value ?? "");
    });
}
