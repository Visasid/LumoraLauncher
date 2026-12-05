import { useId } from "react";
import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";

type Base = { label: string; disabled?: boolean; reset?: () => void };

export function SettingField({ label, children, reset, group = false }: {
  label: string; children: (id: string) => ReactNode; reset?: () => void; group?: boolean;
}) {
  const id = useId();
  return <div className="setting">
    {group ? <span id={id}>{label}</span> : <label htmlFor={id}>{label}</label>}
    <div className="setting-control">
      {children(id)}
      {reset && <button type="button" className="icon setting-reset" aria-label={"Сбросить: " + label}
        title="Восстановить значение по умолчанию" onClick={reset}><RotateCcw /></button>}
    </div>
  </div>;
}

export function SettingSwitch({ label, value, change, disabled, reset }: Base & {
  value: boolean; change: (value: boolean) => void;
}) {
  return <SettingField label={label} reset={reset}>{id =>
    <input id={id} className="switch" type="checkbox" checked={value} disabled={disabled}
      onChange={event => change(event.target.checked)} />}
  </SettingField>;
}

export function SettingRange({ label, value, change, min = 0, max = 100, step = 1, unit = "%", disabled, reset }: Base & {
  value: number; change: (value: number) => void; min?: number; max?: number; step?: number; unit?: string;
}) {
  return <SettingField label={label} reset={reset}>{id => <>
    <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled}
      aria-valuetext={value + unit} onChange={event => change(event.target.valueAsNumber)} />
    <span className="setting-value" aria-hidden="true">{value}{unit}</span>
  </>}</SettingField>;
}

type Options<T extends string | number> = readonly (readonly [T, string])[];

export function SettingSelect<T extends string | number>({ label, value, options, change, reset, disabled }: Base & {
  value: T; options: Options<T>; change: (value: T) => void;
}) {
  return <SettingField label={label} reset={reset}>{id =>
    <select id={id} value={value} disabled={disabled} onChange={event => {
      const option = options[event.target.selectedIndex];
      if (option) change(option[0]);
    }}>
      {options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
    </select>}
  </SettingField>;
}

export function SettingChoice<T extends string>({ label, value, options, change, reset }: Base & {
  value: T | undefined; options: Options<T>; change: (value: T) => void;
}) {
  return <SettingField label={label} reset={reset} group>{id =>
    <div className="segmented" role="group" aria-labelledby={id}>
      {options.map(([key, title]) => <button type="button" key={key} aria-pressed={key === value}
        onClick={() => change(key)}>{title}</button>)}
    </div>}
  </SettingField>;
}

export function resetIfChanged<T>(current: T, standard: T, change: (value: T) => void) {
  return current === standard ? undefined : () => change(standard);
}
