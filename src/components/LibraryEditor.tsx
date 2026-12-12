import { useEffect, useRef, useState } from "react";
import { FolderOpen, Link, Save, X } from "lucide-react";
import { pickPath } from "../lib/platform";
import type { ArtworkIndex } from "../lib/artwork";
import { GameIcon } from "./GameIcon";
import type { Collection, Game, GameInput } from "../lib/platform";

export const blankGame: GameInput = {
  title: "",
  description: "",
  genre: "",
  kind: "exe",
  target: "",
  arguments: [],
  directory: "",
  trackingPath: "",
};

export function EditorDialog({
  name,
  close,
  children,
  className,
  style,
}: {
  name: string;
  close: () => void;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      className={"editor-dialog " + (className ?? "")}
      style={style}
      ref={ref}
      aria-label={name}
      onCancel={event => { event.preventDefault(); close(); }}
    >
      <button
        className="dialog-close icon"
        aria-label="Закрыть"
        onClick={close}
      >
        <X />
      </button>
      <h2>{name}</h2>
      {children}
    </dialog>
  );
}

export function PlaytimeEditor({ game, seconds, save, close }: {
  game: Game; seconds: number; save: (seconds: number) => Promise<void>; close: () => void;
}) {
  const [hours, setHours] = useState(String(Math.floor(seconds / 3600)));
  const [minutes, setMinutes] = useState(String(Math.floor(seconds / 60) % 60));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    const wholeHours = Number(hours);
    const wholeMinutes = Number(minutes);
    if (!/^\d{1,5}$/.test(hours) || !/^\d{1,2}$/.test(minutes) || wholeMinutes > 59) {
      setError("Укажите часы целым числом и минуты от 0 до 59.");
      return;
    }
    const unchanged = wholeHours === Math.floor(seconds / 3600) && wholeMinutes === Math.floor(seconds / 60) % 60;
    setBusy(true);
    setError("");
    try {
      await save(unchanged ? seconds : wholeHours * 3600 + wholeMinutes * 60);
    } catch (problem) {
      setError(String(problem));
      setBusy(false);
    }
  }

  return <EditorDialog name="Наигранное время" close={close}>
    <p>{game.title}</p>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy}>
        <div className="editor-fields">
          <label>Часы<input required inputMode="numeric" maxLength={5} value={hours} onChange={e => setHours(e.target.value)} /></label>
          <label>Минуты<input required inputMode="numeric" maxLength={2} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
        </div>
        <p>Укажите общее время. Новые сессии будут прибавляться автоматически.</p>
        {error && <p className="editor-error" role="alert">{error}</p>}
        <button type="submit" className="primary"><Save /> Сохранить</button>
      </fieldset>
    </form>
  </EditorDialog>;
}

export function GameEditor({
  initial,
  editing,
  close,
  save,
  load,
}: {
  initial: GameInput;
  editing: boolean;
  close: () => void;
  save: (game: GameInput) => Promise<void>;
  load: () => Promise<GameInput | null>;
}) {
  const [value, setValue] = useState(initial);
  const [args, setArgs] = useState(initial.arguments.join("\n"));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  function field<K extends keyof GameInput>(key: K, next: GameInput[K]) {
    setValue((old) => ({ ...old, [key]: next }));
  }
  async function run(action: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function choose(
    kind: "exe" | "directory",
    key: "target" | "directory" | "trackingPath",
  ) {
    const path = await pickPath(kind);
    if (path) field(key, path);
  }
  return (
    <EditorDialog
      name={editing ? "Редактировать игру" : "Добавить игру"}
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(() =>
            save({
              ...value,
              arguments: value.kind === "exe" && args ? args.split("\n") : [],
              directory: value.kind === "exe" ? value.directory : "",
            }),
          );
        }}
      >
        <fieldset disabled={busy}>
          <div className="editor-fields">
            <label>
              Название
              <input
                required
                maxLength={120}
                value={value.title}
                onChange={(e) => field("title", e.target.value)}
              />
            </label>
            <label>
              Жанр
              <input
                maxLength={72}
                value={value.genre}
                onChange={(e) => field("genre", e.target.value)}
              />
            </label>
          </div>
          <label>
            Описание
            <textarea
              rows={2}
              maxLength={4000}
              value={value.description}
              onChange={(e) => field("description", e.target.value)}
            />
          </label>
          <div className="editor-fields launch-fields">
            <label>
              Тип запуска
              <select
                value={value.kind}
                onChange={(e) =>
                  setValue((old) => ({
                    ...old,
                    kind: e.target.value === "uri" ? "uri" : "exe",
                    target: "",
                  }))
                }
              >
                <option value="exe">Файл EXE</option>
                <option value="uri">Ссылка магазина</option>
              </select>
            </label>
            <button
              type="button"
              className="secondary"
              onClick={() =>
                void run(async () => {
                  const game = await load();
                  if (game) {
                    setValue((old) => ({
                      ...game,
                      title: old.title || game.title,
                      genre: old.genre,
                      description: old.description,
                      trackingPath: old.trackingPath,
                    }));
                    setArgs(game.arguments.join("\n"));
                  }
                })
              }
            >
              <FolderOpen /> Из файла или ярлыка
            </button>
          </div>
          <label>
            {value.kind === "exe"
              ? "Исполняемый файл"
              : "Ссылка запуска Steam / Epic"}
            <span className="path-field">
              <input
                required
                value={value.target}
                placeholder={
                  value.kind === "uri" ? "steam://rungameid/123" : ""
                }
                onChange={(e) => field("target", e.target.value)}
              />
              {value.kind === "exe" && (
                <button
                  title="Выбрать EXE"
                  type="button"
                  className="secondary"
                  onClick={() => void run(() => choose("exe", "target"))}
                >
                  <FolderOpen />
                </button>
              )}
            </span>
          </label>
          {value.kind === "exe" && (
            <>
              <label>
                Аргументы запуска
                <textarea
                  rows={2}
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                  placeholder="Один аргумент на строку"
                />
              </label>
              <label>
                Рабочая папка
                <span className="path-field">
                  <input
                    value={value.directory}
                    onChange={(e) => field("directory", e.target.value)}
                  />
                  <button
                    title="Выбрать рабочую папку"
                    type="button"
                    className="secondary"
                    onClick={() =>
                      void run(() => choose("directory", "directory"))
                    }
                  >
                    <FolderOpen />
                  </button>
                </span>
              </label>
            </>
          )}
          <label>
            EXE для учёта времени{" "}
            <small>При запуске через магазин или отдельный лаунчер</small>
            <span className="path-field">
              <input
                value={value.trackingPath}
                onChange={(e) => field("trackingPath", e.target.value)}
              />
              <button
                title="Выбрать процесс игры"
                type="button"
                className="secondary"
                onClick={() => void run(() => choose("exe", "trackingPath"))}
              >
                <Link />
              </button>
            </span>
          </label>
          {error && (
            <p className="editor-error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" type="submit">
            <Save /> Сохранить игру
          </button>
        </fieldset>
      </form>
    </EditorDialog>
  );
}

export function CollectionEditor({
  collection,
  artwork,
  games,
  close,
  save,
}: {
  collection: Collection | null;
  artwork: ArtworkIndex;
  games: Game[];
  close: () => void;
  save: (name: string, ids: string[]) => Promise<void>;
}) {
  const [name, setName] = useState(collection?.name ?? "");
  const [ids, setIds] = useState(collection?.gameIds ?? []);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <EditorDialog
      name={collection ? "Редактировать коллекцию" : "Новая коллекция"}
      close={close}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await save(name, ids);
          } catch (e) {
            setError(String(e));
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Название коллекции
            <input
              required
              maxLength={72}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Найти игру
            <input value={filter} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <div className="collection-checks">
            {games
              .filter((g) =>
                g.title.toLowerCase().includes(filter.toLowerCase()),
              )
              .map((g) => (
                <label key={g.id}>
                  <input
                    type="checkbox"
                    checked={ids.includes(g.id)}
                    onChange={(e) =>
                      setIds(
                        e.target.checked
                          ? [...ids, g.id]
                          : ids.filter((id) => id !== g.id),
                      )
                    }
                  />
                  <GameIcon game={g} artwork={artwork} />
                  <span>{g.title}</span>
                </label>
              ))}
          </div>
          {error && (
            <p className="editor-error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" type="submit">
            <Save /> Сохранить коллекцию
          </button>
        </fieldset>
      </form>
    </EditorDialog>
  );
}
