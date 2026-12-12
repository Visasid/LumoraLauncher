export const effects = {
  rain: "Дождь", snow: "Снег", mist: "Туман", dust: "Пыль", ash: "Пепел", sparks: "Искры",
  fireflies: "Светлячки", plankton: "Планктон", bubbles: "Пузырьки", space: "Космическая пыль",
  stars: "Звёзды", digital: "Цифровые помехи", pixels: "Пиксели", leaves: "Листья", petals: "Лепестки",
  rays: "Световые лучи", flare: "Блик", neon: "Неон", caustics: "Каустика", light: "Мягкий свет",
};
export type Kind = keyof typeof effects;
export const isLight = (kind: Kind) => ["rays","flare","neon","caustics","light"].includes(kind);
export const isWeather = (kind: Kind) => ["rain","snow","mist"].includes(kind);
export const transitions = { standard: "Lumora", fade: "Растворение", darkness: "Из темноты", mist: "Туман",
  light: "Свет", digital: "Цифровой", crt: "Кинескоп", water: "Под водой", pixels: "Пиксели", dust: "Пыль", snow: "Снег" };
export const modes = { constant: "Постоянная", clock: "По времени суток", shuffle: "Случайная при выборе", cycle: "Медленная смена" };
export const qualities = ["Отключено", "Низкое", "Сбалансированное", "Высокое", "Максимальное"];
export const defaults = { enabled:true, intensity:100, quality:2, transitions:true, recommend:true,
  particles:true, weather:true, lighting:true, post:true, ui:true, dynamic:true };
export type Controls = typeof defaults;
export const layer = (kind: Kind, color = "#dcecff", amount = 55, speed = 50) =>
  ({ kind, color, amount, speed, density:55, size:50, wind:50 });
export type Layer = ReturnType<typeof layer>;
export const initial = {
  version:1, enabled:false, preset:"default", intensity:45, curve:100, layers:[] as Layer[],
  post:{ tint:"#85bfff", tone:0, saturation:100, contrast:100, brightness:100, temperature:50,
    vignette:0, grain:0, glow:0, crt:0, aberration:0, vhs:0, water:0, pixel:0 },
  ui:{ accent:"#c4b5fd", secondary:"#eff2ff", glass:"#c4b5fd", strength:0, transparency:55,
    glow:30, edge:57, radius:14, frame:"standard", progress:"standard", heading:"standard" },
  transition:{ kind:"standard" as keyof typeof transitions, duration:360, amount:60 },
  rules:{ mode:"constant" as keyof typeof modes, variants:[] as string[], start:7, end:19, minutes:15, idle:0 },
};
export type Profile = typeof initial;
export const presetIds = ["default","minimal","waste","horror","cyber","ocean","fantasy","cozy","winter","space","retro","industrial","pixel"];
export const bounds: Record<string, [number,number]> = { version:[1,1], curve:[60,160], quality:[0,4],
  duration:[200,500], saturation:[35,150], contrast:[70,130], brightness:[65,125], radius:[3,24],
  start:[0,23], end:[0,23], minutes:[2,120], idle:[0,30] };
const choices: Record<string,string[]> = { preset:presetIds, mode:Object.keys(modes), frame:["standard","halo","line"],
  progress:["standard","gradient","segments"], heading:["standard","classic","modern","wide"] };
function invalid(): never { throw new Error("Некорректный или несовместимый профиль атмосферы."); }
export function record(value: unknown): value is Record<string,unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
// Rebuild only declared fields. Older v1 snapshots may omit newly added defaults.
function decode<T extends object>(shape: T, value: unknown): T {
  if (!record(value)) invalid();
  const out: Record<string,unknown> = { ...shape } as Record<string,unknown>;
  for (const [k,v] of Object.entries(value)) {
    if (!Object.hasOwn(shape,k)) invalid();
    const base = out[k];
    if (k === "layers") {
      if (!Array.isArray(v) || v.length > 6 || new Set(v.map(x => x?.kind)).size !== v.length) invalid();
      out[k] = v.map(x => {
        if (!record(x) || typeof x.kind !== "string" || !Object.hasOwn(effects,x.kind)) invalid();
        return decode(layer(x.kind as Kind),x);
      });
    } else if (k === "variants") {
      if (!Array.isArray(v) || v.length > 6 || !v.every(x => presetIds.includes(x))) invalid();
      out[k] = [...v];
    } else if (typeof base === "object") out[k] = decode(base!,v);
    else {
      if (typeof base !== typeof v) invalid();
      if (typeof v === "number") {
        const [lo,hi] = bounds[k] ?? [0,100];
        if (!Number.isInteger(v) || v < lo || v > hi) invalid();
      }
      if (typeof v === "string") {
        const options = k === "kind" ? Object.keys("density" in shape ? effects : transitions) : choices[k];
        if (!(options ? options.includes(v) : /^#[\da-f]{6}$/i.test(v))) invalid();
      }
      out[k] = v;
    }
  }
  return out as T;
}
export function parseProfile(value: unknown): Profile {
  if (!record(value) || value.version !== 1 || typeof value.enabled !== "boolean" || !Array.isArray(value.layers)) invalid();
  return decode(initial,value);
}
export function stored(value: unknown) {
  try { return parseProfile(value); } catch { return initial; }
}
export function controls(value: unknown) {
  try { return decode(defaults,value); } catch { return defaults; }
}
export interface Policy { smooth:boolean; minimal:boolean; foreground:boolean; running:boolean }
export function resolve(profile: Profile, global: Controls, policy: Policy) {
  const level = Math.min(global.quality, policy.minimal ? 1 : 4);
  if (!level || !profile.enabled || !global.enabled || !global.intensity || !profile.intensity || policy.running) return null;
  const power = Math.pow(profile.intensity / 100,profile.curve / 100) * global.intensity / 100;
  const moving = policy.smooth && policy.foreground && level > 1;
  const layers = profile.layers.filter(l => l.amount && l.density &&
    (isLight(l.kind) ? global.lighting : isWeather(l.kind) ? global.weather : global.particles)).slice(0,[0,2,4,5,6][level]);
  return { profile, power, moving, level, layers, global, boost:0, fps: moving ? (level === 2 ? 30 : 60) : 0 };
}
export type Scene = NonNullable<ReturnType<typeof resolve>>;
