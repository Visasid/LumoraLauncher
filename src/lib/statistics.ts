import { invoke } from "@tauri-apps/api/core";
import { playTime } from "./platform";

export const ranges = [
  ["today", "Сегодня"], ["7", "7 дней"], ["30", "30 дней"], ["90", "90 дней"],
  ["year", "Этот год"], ["all", "Всё время"], ["custom", "Свой период"],
] as const;
export type RangeKey = (typeof ranges)[number][0];
export type Group = "day" | "week" | "month" | "year";
export type DateRange = { start: Date; end: Date };
export type LocalDay = { date: Date; key: string; start: number; bands: [number, number, number, number] };
export type DayStat = { seconds: number; starts: number; earned: number };
export type Rank = { seconds: number; sessions: number; lastStart: number };
export type Longest = { id: number; gameId: string; start: number; seconds: number };
export type Activity = {
  days: DayStat[]; games: Record<string, Rank>; seconds: number; sessions: number;
  firstLaunches: number; bands: number[]; longest: Longest[]; currentStreak: number; longestStreak: number;
};
export type HistoryEntry = Omit<Longest, "seconds"> & {
  seconds: number; status: "completed" | "interrupted" | "adjusted" | "active"; awardCount: number; awardTitles?: string[]; canRecap: boolean;
};
export type History = { entries: HistoryEntry[]; next: [number, number] | null };
export type HistoryFilter = {
  start: number; end: number; before?: [number, number] | null; games?: string[]; status?: HistoryEntry["status"];
};
export type Earned = {
  id: number; gameId: string; title: string; rarity: number | null; date: number | null; hasIcon: boolean;
};

export const epoch = (date: Date) => Math.trunc(date.getTime() / 1000);

export const statistics = {
  origin: () => invoke<number | null>("statistics_origin"),
  activity: (days: LocalDay[], includeAwards: boolean, method = "all") =>
    invoke<Activity>("statistics_activity", { days: days.map(({ start, bands }) => ({ start, bands })), includeAwards, method }),
  history: (filter: HistoryFilter) => invoke<History>("statistics_history", { filter }),
  earned: (start: number, end: number, rare = false, method = "all") =>
    invoke<Earned[]>("statistics_earned", { start, end, rare, method }),
};

export function addDays(date: Date, offset: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + offset);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function dayStart(date: Date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function localDate(date: Date) {
  return [date.getFullYear().toString().padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")].join("-");
}

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
  const [year, month, day] = value.split("-").map(Number);
  const date = dayStart(new Date(2000, 0, 1));
  date.setFullYear(year, month - 1, day);
  return localDate(date) === value ? date : undefined;
}

export function dateRange(key: RangeKey, today: Date, origin: number | null, from: string, to: string): DateRange | undefined {
  const end = addDays(today, 1);
  switch (key) {
    case "today": return { start: today, end };
    case "year": return { start: new Date(today.getFullYear(), 0, 1), end };
    case "all": return { start: origin == null ? today : dayStart(new Date(Math.min(origin * 1000, today.getTime()))), end };
    case "custom": {
      const start = parseDate(from), last = parseDate(to);
      if (!start || !last || start > last || last > today) return;
      return { start, end: addDays(last, 1) };
    }
    default: return { start: addDays(today, 1 - Number(key)), end };
  }
}

export function calendarDays({ start, end }: DateRange) {
  const result: LocalDay[] = [];
  for (let date = start; date < end; date = addDays(date, 1)) {
    if (result.length === 40_000) return [];
    const bands = [6, 12, 18, 24].map(hour => {
      const boundary = new Date(date);
      boundary.setHours(hour, 0, 0, 0);
      return epoch(boundary);
    }) as LocalDay["bands"];
    result.push({ date, key: localDate(date), start: epoch(date), bands });
  }
  return result;
}

export const dateShort = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
export const dateFull = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
export const monthName = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
export const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
export const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
export const bandLabels = ["00–06", "06–12", "12–18", "18–24"];
export const weekIndex = (date: Date) => (date.getDay() + 6) % 7;

export interface Point extends DayStat { key: string; first: Date; last: Date; label: string; }

export function groupDays(days: LocalDay[], values: DayStat[], group: Group): Point[] {
  const points: Point[] = [];
  for (const [index, { date, key }] of days.entries()) {
    const id = group === "year" ? key.slice(0, 4)
      : group === "month" ? key.slice(0, 7)
        : group === "week" ? localDate(addDays(date, -weekIndex(date))) : key;
    const current = points.at(-1);
    const stat = values[index] ?? { seconds: 0, starts: 0, earned: 0 };
    if (current?.key === id) {
      current.seconds += stat.seconds;
      current.starts += stat.starts;
      current.earned += stat.earned;
      current.last = date;
    } else {
      points.push({ key: id, first: date, last: date, label: "", ...stat });
    }
  }
  for (const point of points) {
    point.label = group === "year" ? point.key : group === "month" ? monthName.format(point.first)
      : point.first === point.last ? dateShort.format(point.first)
        : dateShort.format(point.first) + " – " + dateShort.format(point.last);
  }
  return points;
}

export function duration(seconds: number) {
  return seconds > 0 && seconds < 60 ? Math.round(seconds) + " сек." : playTime(Math.max(0, Math.round(seconds)));
}
