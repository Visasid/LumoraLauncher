import { useState } from "react";
import type { CSSProperties } from "react";
import { CalendarDays, ChartColumn, ChartNoAxesCombined } from "lucide-react";
import { dateFull, dateShort, duration, weekIndex, weekdays } from "../lib/statistics";
import type { DayStat, LocalDay, Point } from "../lib/statistics";

export function ActivityChart({ points, achievements = false, open }: {
  points: Point[]; achievements?: boolean; open?: (point: Point) => void;
}) {
  const [shape, setShape] = useState("bars");
  const [selectedKey, setSelected] = useState("");
  const value = (point: Point) => achievements ? point.earned : point.seconds;
  const selected = points.find(point => point.key === selectedKey)
    ?? [...points].reverse().find(point => value(point) > 0) ?? points.at(-1);
  const max = Math.max(1, ...points.map(value));
  const line = points.map((point, i) => [(i + .5) * 100 / points.length, 94 - 88 * value(point) / max]);
  const path = line.map(pair => pair.join(",")).join(" ");
  const step = Math.max(1, Math.ceil(points.length / 8));

  return <>
    <div className="stats-chart-heading">
      <div className="stats-chart-highlight">
        <strong>{selected ? achievements ? selected.earned.toLocaleString("ru") : duration(selected.seconds) : "—"}</strong>
        <span>{selected?.label}{!achievements && selected ? " · начато сессий: " + selected.starts : ""}</span>
      </div>
      <div className="segmented" role="group" aria-label="Вид графика">
        <button aria-label="Столбчатый график" aria-pressed={shape === "bars"} onClick={() => setShape("bars")}><ChartColumn /></button>
        <button aria-label="Линейный график" aria-pressed={shape === "line"} onClick={() => setShape("line")}><ChartNoAxesCombined /></button>
      </div>
    </div>
    <div className="stats-chart-scroll">
      <div className="stats-chart" style={{ "--points": Math.max(1, points.length) } as CSSProperties} data-shape={shape}>
        {shape === "line" && line.length > 0 && <svg viewBox="0 0 100 100" preserveAspectRatio="none"
          className="stats-chart-line" aria-hidden="true">
          <polygon points={line[0][0] + ",95 " + path + " " + line.at(-1)![0] + ",95"} />
          {line.length > 1 && <polyline points={path} vectorEffect="non-scaling-stroke" />}
        </svg>}
        <div className="stats-chart-points">
          {points.map((point, i) => {
            const caption = point.label + " · " + (achievements ? point.earned + " достижений" : duration(point.seconds));
            return <button key={point.key} type="button" aria-label={caption} title={caption}
              aria-pressed={selected?.key === point.key} onFocus={() => setSelected(point.key)}
              onPointerEnter={() => setSelected(point.key)}
              onClick={() => { setSelected(point.key); open?.(point); }}
              style={{ "--point": value(point) / max * 88 + "%" } as CSSProperties}>
              {shape === "bars" ? <i className="stats-chart-bar" /> : <i className="stats-chart-dot" />}
              <span>{i % step === 0 || i === points.length - 1 ? point.label : ""}</span>
            </button>;
          })}
        </div>
      </div>
    </div>
  </>;
}

export function ActivityCalendar({ days, values, year, years, chooseYear, selected, chooseDay }: {
  days: LocalDay[]; values: DayStat[]; year: string; years: number[]; selected?: string;
  chooseYear: (year: string) => void; chooseDay: (day: LocalDay) => void;
}) {
  const offset = days.length ? weekIndex(days[0].date) : 0;
  const intensity = (seconds: number) => seconds === 0 ? 0 : seconds < 1800 ? 1 : seconds < 3600 ? 2 : seconds < 10800 ? 3 : 4;
  return <>
    <div className="stats-panel-title">
      <h2><CalendarDays /> Календарь активности</h2>
      <select aria-label="Год календаря" value={year} onChange={e => chooseYear(e.target.value)}>
        <option value="rolling">Последние 12 месяцев</option>
        {years.map(item => <option key={item}>{item}</option>)}
      </select>
    </div>
    <div className="stats-calendar-scroll">
      <div className="stats-calendar">
        {weekdays.map((day, i) => <span className="stats-calendar-weekday" key={day}
          style={{ gridColumn: 1, gridRow: i + 2 }}>{i % 2 === 0 ? day : ""}</span>)}
        {days.map((day, i) => {
          const column = 2 + Math.floor((offset + i) / 7);
          const row = 2 + (offset + i) % 7;
          const stat = values[i];
          const caption = dateFull.format(day.date) + " · " + (stat ? duration(stat.seconds) : "нет данных")
            + (stat?.earned ? " · достижений: " + stat.earned : "");
          const label = new Intl.DateTimeFormat("ru-RU", { month: "short" }).format(day.date);
          return <div className="stats-calendar-slot" key={day.key} style={{ gridColumn: column, gridRow: row }}>
            {(i === 0 || day.date.getDate() === 1 && column > 2) && <span className="stats-calendar-month" aria-hidden="true"
              style={{ "--week-row": row - 2 } as CSSProperties}>{label}</span>}
            <button type="button" aria-label={caption} title={caption} aria-pressed={selected === day.key}
              className="stats-calendar-day" data-intensity={intensity(stat?.seconds ?? 0)}
              onClick={() => chooseDay(day)} />
          </div>;
        })}
      </div>
    </div>
    <div className="stats-calendar-legend"><span>Нет активности</span>
      {[0, 1, 2, 3, 4].map(level => <i key={level} className="stats-calendar-day" data-intensity={level}
        title={["0 минут", "Менее 30 минут", "30–59 минут", "1–3 часа", "От 3 часов"][level]} />)}
      <span>От 3 ч.</span>
    </div>
  </>;
}

const palette = ["#bf9cff", "#8b7bf1", "#5f93ea", "#6cbfbf", "#d28acb", "#e0a67d", "#68687d"];

export function Distribution({ values }: { values: { label: string; seconds: number }[] }) {
  const [label, setLabel] = useState("");
  const total = values.reduce((sum, value) => sum + value.seconds, 0);
  let angle = 0;
  const segments = values.map(({ seconds }, index) => {
    const start = angle;
    angle += seconds / total * 100;
    const color = palette[index % palette.length];
    return color + " " + start + "% " + angle + "%";
  });
  const selected = values.find(value => value.label === label);
  if (!total) return <p className="stats-muted">За этот период нет игрового времени.</p>;
  return <div className="stats-distribution">
    <div className="stats-donut" style={{ "--segments": segments.join(", ") } as CSSProperties}>
      <div><strong>{duration(selected?.seconds ?? total)}</strong><span>{selected?.label ?? "Всего"}</span></div>
    </div>
    <div className="stats-donut-legend">
      {values.map((value, index) => <button key={value.label} type="button" aria-pressed={selected === value}
        onPointerEnter={() => setLabel(value.label)} onFocus={() => setLabel(value.label)} onClick={() => setLabel(value.label)}>
        <i style={{ background: palette[index % palette.length] }} />
        <span>{value.label}</span><b>{Math.round(value.seconds / total * 100)}%</b>
      </button>)}
    </div>
  </div>;
}

export function historyDate(epoch: number) {
  return dateShort.format(epoch * 1000);
}
