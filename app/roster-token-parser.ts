import { t } from "./i18n";
import { airportLocalDateTimeToDate, utcToAirportLocal } from "./airport-timezones";

export type LocalRosterItem = {
  id: string;
  sourceCode: string;
  type: "flight" | "off" | "training";
  startDate: string;
  endDate: string;
  startAt: string;
  endAt: string;
  flightNo: string;
  depAirport: string;
  arrAirport: string;
  aircraft: string;
  layoverCity: string;
  hotelName: string;
  note: string;
  confidence: number;
};

export type LocalRosterAnalysis = {
  summary: string;
  periodStart: string;
  periodEnd: string;
  timezoneNote: string;
  items: LocalRosterItem[];
};

export type PdfToken = {
  page: number;
  text: string;
  x: number;
  y: number;
  width: number;
};

const monthNumbers: Record<string, string> = {
  JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06",
  JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12",
};

const trainingCodes = new Set([
  "FAID", "RECI", "REC", "SEC", "DGCS", "CRMR", "CRM", "SEP",
  "AVMED", "GROUND", "TRAINING",
]);

const nonAirportCodes = new Set([
  "ACT", "ALL", "CCM", "DOF", "DOFF", "DUT", "FAI", "LVE", "NOA",
  "OFF", "REC", "REQ", "RPT", "SEC", "SIM", "SNY", "STB", "UTC",
]);

function isoDate(dayMonth: string, year: string, startMonth?: string, endYear?: string) {
  const match = dayMonth.toUpperCase().match(/^(\d{2})([A-Z]{3})$/);
  const month = match ? monthNumbers[match[2]] : null;
  // 12월→1월처럼 해를 넘기는 로스터: 시작 월보다 앞선 월은 종료 연도
  const resolvedYear = month && startMonth && endYear && month < startMonth ? endYear : year;
  return match && month ? `${resolvedYear}-${month}-${match[1]}` : "";
}

function nearestHeader(token: PdfToken, headers: PdfToken[]) {
  let nearest: PdfToken | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const header of headers) {
    if (header.page !== token.page) continue;
    const current = Math.abs(token.x + token.width / 2 - (header.x + header.width / 2));
    if (current < distance) {
      distance = current;
      nearest = header;
    }
  }
  return distance <= 25 ? nearest : null;
}

function blankItem(type: LocalRosterItem["type"], date: string): LocalRosterItem {
  return {
    id: crypto.randomUUID(),
    sourceCode: "",
    type,
    startDate: date,
    endDate: "",
    startAt: "",
    endAt: "",
    flightNo: "",
    depAirport: "",
    arrAirport: "",
    aircraft: "",
    layoverCity: "",
    hotelName: "",
    note: "",
    confidence: 0.9,
  };
}

function normalizedValue(token: PdfToken) {
  return token.text.trim().toUpperCase();
}

function timeValue(value: string) {
  return value.match(/^(\d{2}):(\d{2})(?:\(\+?\d+\))?$/)?.slice(1, 3).join(":") ?? "";
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function arrivalDate(
  date: string,
  departureTime: string,
  arrivalTime: string,
  departureAirport: string,
  arrivalAirport: string,
) {
  const departure = airportLocalDateTimeToDate(
    `${date}T${departureTime}`,
    departureAirport,
    "airport-local",
  );
  for (let dayOffset = 0; dayOffset <= 2; dayOffset += 1) {
    const candidate = addDays(date, dayOffset);
    const arrival = airportLocalDateTimeToDate(
      `${candidate}T${arrivalTime}`,
      arrivalAirport,
      "airport-local",
    );
    if (!departure || !arrival || arrival.getTime() > departure.getTime()) return candidate;
  }
  return addDays(date, 1);
}

function firstIndexAfter(values: string[], start: number, predicate: (value: string) => boolean) {
  for (let index = start; index < values.length; index += 1) {
    if (predicate(values[index])) return index;
  }
  return -1;
}

function parseFlightBlock(block: PdfToken[], date: string, utcTimes: boolean) {
  const values = block.map(normalizedValue);
  const flightNo = values[0];
  if (!/^\d{1,4}$/.test(flightNo)) return null;

  const departureIndex = firstIndexAfter(
    values,
    1,
    (value) => /^[A-Z]{3}$/.test(value) && !nonAirportCodes.has(value),
  );
  if (departureIndex < 0) return null;
  const departureTimeIndex = firstIndexAfter(values, departureIndex + 1, (value) => Boolean(timeValue(value)));
  if (departureTimeIndex < 0) return null;
  const arrivalIndex = firstIndexAfter(
    values,
    departureTimeIndex + 1,
    (value) => /^[A-Z]{3}$/.test(value) && !nonAirportCodes.has(value),
  );
  if (arrivalIndex < 0) return null;
  const arrivalTimeIndex = firstIndexAfter(values, arrivalIndex + 1, (value) => Boolean(timeValue(value)));
  if (arrivalTimeIndex < 0) return null;

  const departureTime = timeValue(values[departureTimeIndex]);
  const arrivalTime = timeValue(values[arrivalTimeIndex]);
  const departureAirport = values[departureIndex];
  const arrivalAirport = values[arrivalIndex];
  const endDate = arrivalDate(
    date,
    departureTime,
    arrivalTime,
    departureAirport,
    arrivalAirport,
  );
  const flight = blankItem("flight", "");
  flight.sourceCode = flightNo;
  flight.flightNo = flightNo;
  flight.depAirport = departureAirport;
  flight.arrAirport = arrivalAirport;
  flight.startAt = `${date}T${departureTime}`;
  flight.endAt = `${endDate}T${arrivalTime}`;
  flight.confidence = 0.94;
  if (utcTimes) {
    // 카타르 로스터는 비행 시각을 UTC로 적는다. 앱은 공항 현지 시각으로 저장하므로 여기서 바꾼다.
    const departureUtc = Date.parse(`${date}T${departureTime}:00Z`);
    const plusDays = Number(values[arrivalTimeIndex].match(/\(\+?(\d+)\)/)?.[1] ?? 0);
    let arrivalUtc = Date.parse(`${date}T${arrivalTime}:00Z`) + plusDays * 86_400_000;
    if (arrivalUtc <= departureUtc) arrivalUtc += 86_400_000;
    const startAt = utcToAirportLocal(departureUtc, departureAirport);
    const endAt = utcToAirportLocal(arrivalUtc, arrivalAirport);
    if (startAt && endAt) {
      flight.startAt = startAt;
      flight.endAt = endAt;
    } else {
      // 시간대를 모르는 공항: UTC 그대로 두고, 확인이 필요하다는 뜻으로 신뢰도를 낮춘다
      flight.endAt = new Date(arrivalUtc).toISOString().slice(0, 16);
      flight.confidence = 0.5;
    }
  }
  return flight;
}

export function analyzeRosterTokens(tokens: PdfToken[]): LocalRosterAnalysis {
  const joined = tokens.map((token) => token.text).join(" ");
  const period = joined.match(
    /(?:Period\s*:\s*)?(\d{2})[-/]([A-Za-z]{3})[-/](\d{4})\s*[-–]\s*(\d{2})[-/]([A-Za-z]{3})[-/](\d{4})/i,
  );
  const headers = tokens.filter((token) => /^\d{2}[A-Za-z]{3}$/.test(token.text.trim()));
  // 카타르 로스터 머리말: "All times are in UTC except for OFF & Leave"
  const utcTimes = /all times are in utc/i.test(joined);
  // Period 줄이 없으면 올해로 본다. 다만 12월에 올린 1월 로스터가 작년으로 들어가지 않게, 반년 넘게 차이 나면 가까운 해로 옮긴다.
  const today = new Date();
  const firstMonth = Number(monthNumbers[headers[0]?.text.trim().slice(2).toUpperCase() ?? ""]);
  const monthGap = firstMonth ? firstMonth - (today.getMonth() + 1) : 0;
  const year =
    period?.[3] ?? String(today.getFullYear() + (monthGap < -6 ? 1 : monthGap > 6 ? -1 : 0));
  const grouped = new Map<string, PdfToken[]>();

  // 일정표 아래의 STATISTICS·호텔·교육 안내표는 날짜 칸이 아니다. 거기 적힌 "GROUND" 같은 단어가 교육으로 잡히지 않게 자른다.
  const tableFloor = new Map<number, number>();
  for (const token of tokens) {
    if (!/^(STATISTICS|CREW MESSAGE|HOTEL DETAILS|TRAINING DETAILS)$/i.test(token.text.trim())) continue;
    tableFloor.set(token.page, Math.max(tableFloor.get(token.page) ?? -Infinity, token.y));
  }

  for (const token of tokens) {
    const header = nearestHeader(token, headers);
    if (!header || token.y >= header.y || token.text === header.text) continue;
    if (token.y <= (tableFloor.get(token.page) ?? -Infinity)) continue;
    const key = `${header.page}:${header.text}:${header.x.toFixed(1)}`;
    const list = grouped.get(key) ?? [];
    list.push(token);
    grouped.set(key, list);
  }

  const items: LocalRosterItem[] = [];
  for (const header of headers) {
    const date = isoDate(
      header.text.trim(),
      year,
      period ? monthNumbers[period[2].toUpperCase()] : undefined,
      period?.[6],
    );
    if (!date) continue;
    const key = `${header.page}:${header.text}:${header.x.toFixed(1)}`;
    const column = (grouped.get(key) ?? []).sort((a, b) => b.y - a.y || a.x - b.x);
    const values = column.map((token) => token.text.trim().toUpperCase()).filter(Boolean);

    if (values.some((value) => /^(?:OFF|DOFF|LVE)$/.test(value))) {
      items.push(blankItem("off", date));
    }
    if (values.some((value) => trainingCodes.has(value) || /^\d{1,3}DR$/.test(value))) {
      items.push(blankItem("training", date));
    }

    // QR1~QR9처럼 한 자리 편명도 있다. 다른 한 자리 숫자와 헷갈리지 않게, 바로 뒤가 공항 코드일 때만 편명으로 본다.
    const numberIndexes = values.flatMap((value, index) =>
      /^\d{2,4}$/.test(value) ||
      (/^\d$/.test(value) &&
        /^[A-Z]{3}$/.test(values[index + 1] ?? "") &&
        !nonAirportCodes.has(values[index + 1]))
        ? [index]
        : [],
    );
    for (let index = 0; index < numberIndexes.length; index += 1) {
      const start = numberIndexes[index];
      const end = numberIndexes[index + 1] ?? values.length;
      const flight = parseFlightBlock(column.slice(start, end), date, utcTimes);
      if (flight) items.push(flight);
    }
  }

  const unique = Array.from(
    new Map(
      items.map((item) => [
        [item.type, item.startDate || item.startAt, item.flightNo, item.depAirport, item.arrAirport].join("|"),
        item,
      ]),
    ).values(),
  ).sort((a, b) =>
    (a.startDate || a.startAt.slice(0, 10)).localeCompare(
      b.startDate || b.startAt.slice(0, 10),
    ),
  );

  if (!unique.length) {
    throw new Error(t("이 카타르 로스터에서 비행·휴무·교육 일정을 찾지 못했어요."));
  }

  const dates = unique.map((item) => item.startDate || item.startAt.slice(0, 10));
  const counts = unique.reduce(
    (acc, item) => ({ ...acc, [item.type]: acc[item.type] + 1 }),
    { flight: 0, off: 0, training: 0 },
  );
  return {
    summary: t("비행 {0}개 · 휴무 {1}개 · 교육 {2}개", counts.flight, counts.off, counts.training),
    periodStart: dates[0],
    periodEnd: dates[dates.length - 1],
    timezoneNote: utcTimes
      ? t("PDF 원본은 기기 안에서만 읽었어요. 로스터의 UTC 시각은 각 공항의 현지 시각으로 바꿨어요.")
      : t("PDF 원본은 기기 안에서만 읽었으며 날짜·편명·출도착 공항·현지 시각만 추출했어요."),
    items: unique,
  };
}
