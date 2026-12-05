import { useEffect } from "react";
import { Download, ExternalLink, PackageCheck, RefreshCw, X } from "lucide-react";
import { updateDefaults } from "../lib/update";
import { resetIfChanged, SettingSelect, SettingSwitch } from "./SettingControls";
import type { LumoraUpdate, Release } from "../lib/update";

const statusText = {
  idle: "Готово к проверке обновлений",
  checking: "Проверка обновлений…",
  current: "Установлена актуальная версия",
  available: "Доступно обновление",
  download: "Скачивание обновления…",
  ready: "Обновление готово к установке",
  install: "Подготовка к установке и перезапуску…",
  unavailable: "Проверка обновлений недоступна",
};
const toggles = [
  ["startup", "Проверять при запуске"],
  ["autoDownload", "Скачивать обновления автоматически"],
  ["onClose", "Устанавливать скачанное обновление при закрытии"],
  ["beta", "Получать предварительные версии"],
  ["notify", "Уведомлять о новых версиях"],
  ["whatsNew", "Показывать список изменений после обновления"],
] as const;
const categories: Record<string, string> = {
  "добавлено": "added", "улучшено": "improved", "изменено": "changed",
  "исправлено": "fixed", "удалено": "removed",
};

function size(bytes: number) {
  return (bytes / 1048576).toLocaleString("ru", { maximumFractionDigits: 1 }) + " МиБ";
}

function date(value: Date) {
  return value.toLocaleDateString("ru", { day: "numeric", month: "long", year: "numeric" });
}

function Notes({ release }: { release: Release }) {
  return <div className="update-notes">
    {release.changelog.split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith("<")).map((line, index) => {
      if (/^#{1,6}\s/.test(line)) {
        const title = line.replace(/^#+\s+/, "");
        return <h4 key={index} data-category={categories[title.toLocaleLowerCase("ru")]}>{title}</h4>;
      }
      if (/^\s*[-*+]\s/.test(line)) {
        return <p key={index} className="update-note-item">{line.replace(/^\s*[-*+]\s+/, "")}</p>;
      }
      return <p key={index}>{line}</p>;
    })}
  </div>;
}

function UpdateProgress({ update }: { update: LumoraUpdate }) {
  const { progress } = update;
  const verifying = progress?.phase === "verify";
  const measured = !verifying && progress && progress.total > 0 ? progress : undefined;
  const label = verifying ? "Проверка целостности файла" : "Загрузка обновления";
  return <div className="update-progress">
    <progress className="update-meter" aria-label={label} max={measured?.total} value={measured?.received} />
    {measured ? <div className="update-progress-details">
      <span>{size(measured.received)} из {size(measured.total)} · {size(measured.bytesPerSecond)}/с</span>
      <strong>{Math.floor(measured.received / measured.total * 100)}%</strong>
    </div> : <span role="status">{verifying ? "Проверка целостности файла…" : "Подключение к GitHub…"}</span>}
    {!verifying && <button className="secondary" onClick={() => void update.cancel()}>Отменить загрузку</button>}
  </div>;
}

export function AboutLumora({ update, runningGame, focus }: { update: LumoraUpdate; runningGame: boolean; focus: boolean }) {
  const { build, prefs, state, available, history, message } = update;
  const busy = state === "checking" || state === "download" || state === "install";
  useEffect(() => {
    if (!focus) return;
    document.querySelector<HTMLHeadingElement>("#lumora-update-heading")?.focus();
  }, [focus]);

  return <section className="settings-panel update-about" aria-labelledby="lumora-update-heading">
    <h2 id="lumora-update-heading" tabIndex={-1}><img src="/brand/symbol.svg" alt="" /> О Lumora</h2>
    <p className="update-build">Версия {build.version} · {prefs.beta ? "Beta" : "Stable"}
      {build.commit && <> · Сборка <code>{build.commit.slice(0, 12)}</code></>}
      {build.buildDate && <> · {date(new Date(build.buildDate))}</>}
    </p>
    <UpdateWhatsNew update={update} />
    <div className="setting update-status">
      <div>
        <strong role="status">{build.releases ? statusText[state] : "Источник обновлений ещё не подключён"}</strong>
        {update.lastCheck && <small>Последняя проверка {new Date(update.lastCheck * 1000).toLocaleString("ru")}</small>}
      </div>
      <button className="secondary" disabled={busy || state === "ready" || !build.releases} onClick={() => void update.check()}>
        <RefreshCw /> Проверить обновления
      </button>
    </div>
    {message && <p className="editor-error" role="alert">{message}</p>}
    {available && <>
      <div className="update-version">
        <strong>Lumora {available.version}</strong>
        <span>{date(new Date(available.publishedAt))} · {size(available.size)}</span>
      </div>
      <Notes release={available} />
      {state === "download" ? <UpdateProgress update={update} /> : <div className="update-actions">
        <button className="primary" disabled={busy || runningGame} onClick={() => void (state === "ready" ? update.install() : update.download(available, true))}>
          <Download /> {state === "ready" ? "Установить и перезапустить" : "Обновить и перезапустить"}
        </button>
        {state === "ready" ? <button className="secondary" aria-pressed={prefs.onClose}
          onClick={() => void update.preferences("onClose", !prefs.onClose)}>Установить при закрытии</button>
          : <button className="secondary" disabled={busy} onClick={() => void update.download(available, false, true)}>Скачать и установить при закрытии</button>}
        <button className="secondary" disabled={busy} onClick={() => void update.skip()}>Пропустить эту версию</button>
        <button className="secondary" onClick={() => void update.open(available.version)}><ExternalLink /> Страница релиза</button>
      </div>}
      {runningGame && <p className="update-muted">Установка доступна после завершения игры.</p>}
    </>}
    {toggles.map(([key, label]) => {
      const change = (value: boolean) => { void update.preferences(key, value); };
      return <SettingSwitch key={key} label={label} value={prefs[key]} change={change} disabled={key === "beta" && busy}
        reset={key === "beta" && busy ? undefined : resetIfChanged(prefs[key], updateDefaults[key], change)} />;
    })}
    <SettingSelect label="Проверка в фоне" value={prefs.interval}
      options={[[0, "Выкл."], [1, "Каждый час"], [6, "Каждые 6 часов"], [24, "Раз в сутки"]]}
      change={value => void update.preferences("interval", value)}
      reset={resetIfChanged(prefs.interval, updateDefaults.interval, value => void update.preferences("interval", value))} />
    <div className="update-actions">
      {build.releases && <button className="secondary" onClick={() => void update.open()}><ExternalLink /> История релизов на GitHub</button>}
    </div>
    {history.length > 0 && <details className="update-history">
      <summary>Установленные обновления</summary>
      {history.map(release => <details key={release.version}>
        <summary>{release.version} · {date(new Date(release.publishedAt))}</summary>
        <Notes release={release} />
      </details>)}
    </details>}
  </section>;
}

export function UpdateNotice({ update, details }: { update: LumoraUpdate; details: () => void }) {
  const release = update.installed ?? update.available;
  if (!release || !update.installed && !update.notice) return null;
  return <aside className="notice update-notice" aria-label="Обновление Lumora">
    <img src="/brand/symbol.svg" alt="" />
    <div>
      <strong>{update.installed ? "Что нового в Lumora" : "Доступно обновление Lumora"}</strong>
      <p>{update.installed ? release.version : `${update.build.version} → ${release.version} · ${size(release.size)}`}</p>
      <div className="update-actions">
        <button className="secondary" onClick={details}>{update.installed ? "Список изменений" : "Подробнее"}</button>
        <button className="secondary" onClick={update.installed ? update.acknowledge : update.later}>{update.installed ? "Готово" : "Позже"}</button>
      </div>
    </div>
  </aside>;
}

export function UpdateInstalling({ update }: { update: LumoraUpdate }) {
  if (update.state !== "install") return null;
  return <div className="update-installing" role="status">
    <img src="/brand/symbol.svg" alt="" />
    <strong>{update.build.version} → {update.available?.version}</strong>
    <p><PackageCheck /> Подготовка к установке и перезапуску…</p>
    <progress className="update-meter" aria-label="Подготовка к установке" />
  </div>;
}

export function UpdateWhatsNew({ update }: { update: LumoraUpdate }) {
  const release = update.installed;
  if (!release) return null;
  return <div className="update-version update-installed">
    <div>
      <strong>Что нового в Lumora {release.version}</strong>
      <Notes release={release} />
    </div>
    <button className="secondary" onClick={update.acknowledge} aria-label="Закрыть список изменений"><X /></button>
  </div>;
}
