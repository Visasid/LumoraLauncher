import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Eye, RotateCcw, Sparkles, Wind } from "lucide-react";
import type { Game, Settings } from "../lib/platform";
import type { GameAppearance } from "../lib/appearance";
import { paletteKey, usePalette } from "../lib/appearance";
import { artUrl, videoUrl } from "../lib/artwork";
import type { GameArtwork } from "../lib/artwork";
import { EditorDialog } from "../components/LibraryEditor";
import { GameBackdrop } from "../components/GameBackdrop";
import { SettingSwitch, SettingRange, SettingSelect } from "../components/SettingControls";
import { controls, initial, parseProfile, qualities, stored } from "./model";
import type { Controls, Profile } from "./model";
import { attributes, styling, useScene } from "./Scene";
import { preset, presets, recommend } from "./presets";
import { Advanced } from "./Advanced";
import { Themes } from "./ThemeLibrary";

export function AtmosphereSettings({settings,update}:{settings:Settings;update:(s:Settings)=>void}){
  const value=controls(settings.atmosphere);
  function change(patch:Partial<Controls>){update({...settings,atmosphere:{...value,...patch}})}
  function toggle(k:Exclude<keyof Controls,"intensity"|"quality">,label:string){
    return <SettingSwitch label={label} value={value[k]} change={v=>change({[k]:v})}/>;
  }
  return <section className="settings-panel">
    <h2 data-setting-search="Atmosphere Engine погода эффекты"><Wind/> Атмосфера игр</h2>
    <p className="settings-hint">Выберите стиль в меню игры → Оформление → Атмосфера. Без профиля игра сохраняет обычный вид.</p>
    {toggle("enabled","Включить атмосферу игр")}
    <SettingRange label="Общая интенсивность атмосферы" value={value.intensity} change={intensity=>change({intensity})}/>
    <SettingSelect label="Качество атмосферы" value={value.quality} options={qualities.map((q,i)=>[i,q])} change={quality=>change({quality})}/>
    {toggle("transitions","Атмосферные переходы")}
    {toggle("recommend","Рекомендовать стили")}
    <details><summary>Дополнительные параметры атмосферы</summary>
      {toggle("particles","Частицы")}{toggle("weather","Погода")}{toggle("lighting","Освещение")}
      {toggle("post","Постобработка")}{toggle("ui","Стилизация интерфейса")}{toggle("dynamic","Динамическая атмосфера")}
    </details>
  </section>;
}

interface Props {
  game:Game; value?:GameAppearance; media?:GameArtwork["assets"]; app?:number;
  settings:Settings; foreground:boolean; smooth:boolean; running:boolean;
  update:(value:Profile|null)=>void;
}
export function AtmosphereEntry(props:Props){
  const [open,setOpen]=useState(false);
  const profile=stored(props.value?.atmosphere);
  return <>
    <button className="air-entry secondary" onClick={()=>setOpen(true)}><Wind/> Атмосфера
      <small>{profile.enabled?preset(profile.preset).title+" · "+profile.intensity+"%":"Выкл."}</small>
    </button>
    {open && <Editor {...props} close={()=>setOpen(false)}/>}
  </>;
}
function Editor({game,value,media,app,settings,foreground,smooth,running,update,close}:Props & {close:()=>void}){
  const [draft,set]=useState(()=>stored(value?.atmosphere));
  const [original,compare]=useState(false);
  const [replay,play]=useState(0);
  const [error,fail]=useState("");
  const [busy,saving]=useState(false);
  const [advanced,expand]=useState(false);
  const [library,browse]=useState(false);
  const global=controls(settings.atmosphere);
  const options=value?.options??{};
  const color=usePalette(game.id,paletteKey(media),settings.adaptiveColors);
  const accent=options.accent??(settings.adaptiveColors?color??game.accent:"#c4b5fd");
  const suggestion=recommend([game.title,game.genre,game.description,game.subtitle].join(" "),app,color??game.accent);
  const scene=useScene(original?"":game.id,draft,settings,smooth,foreground,running,true);
  function edit(next:Profile){set(next);compare(false);fail("")}
  function choose(p:Profile){edit({...p,intensity:draft.intensity});play(n=>n+1)}
  async function save(){
    saving(true);
    try{
      const profile=draft===initial?null:parseProfile(draft);
      await invoke("atmosphere_save",{id:game.id,profile});
      update(profile);close();
    }catch(e){fail(String(e));saving(false)}
  }
  return <EditorDialog name="Атмосфера игры" className="air-editor" close={()=>{if(!busy)close()}}>
    <div className="air-work">
      <aside>
        <figure className="air-preview" {...attributes(scene)} style={{...styling(scene,settings,accent),"--base":accent} as React.CSSProperties}>
          <GameBackdrop hero={artUrl(media?.hero?.file)??game.hero} fallback={game.hero}
            animation={artUrl(media?.hero?.animation)} video={videoUrl(value?.video)}
            active foreground={foreground} live={smooth&&!running&&(options.liveBackground??settings.liveBackgrounds)}
            parallax={0} smooth={smooth} options={options} scene={scene} replay={replay}/>
          <figcaption><small>{original?"Исходный фон":"Предпросмотр"}</small>
            <strong className="air-title">{game.title}</strong>
            <span className="air-sample" data-material="liquid">▶　Играть</span>
          </figcaption>
        </figure>
        <div className="air-tools">
          <button className="secondary" aria-pressed={original} onClick={()=>compare(!original)}><Eye/>{original?"К эффектам":"Без эффектов"}</button>
          <button className="secondary" disabled={!scene?.moving||!global.transitions||scene.profile.transition.kind==="standard"} onClick={()=>play(replay+1)}>Переход</button>
        </div>
        <SettingSwitch label="Включить атмосферу" value={draft.enabled} change={enabled=>edit({...draft,enabled})}/>
        <SettingRange label="Интенсивность стиля" value={draft.intensity} change={intensity=>edit({...draft,intensity})}/>
        {global.recommend && suggestion!==presets[0] && <button className="air-suggest secondary" onClick={()=>choose(suggestion.profile)}>
          <Sparkles/> Рекомендуем · {suggestion.title}</button>}
        {!original && draft.enabled && !scene && <small>Эффекты приостановлены. Проверьте интенсивность и общие настройки атмосферы.</small>}
      </aside>
      <section className="air-options">
        <Themes draft={draft} edit={edit} visible={library}/>
        {library ? null : advanced ? <Advanced draft={draft} edit={edit} global={global}/> : <>
        <h3>Атмосферный стиль</h3>
        <div className="air-cards">{presets.map(({title,caption,image,profile,cost})=>
          <button key={title} aria-label={title} aria-pressed={profile.preset===draft.preset}
            data-pad-initial={profile.preset===draft.preset?"":undefined}
            onClick={()=>choose(profile)}>
            <span style={{backgroundImage:"linear-gradient(140deg,"+profile.post.tint+"75,transparent),url(/art/"+image+".webp)"}}>
              <small title="Нагрузка">{cost}</small>
              {profile.preset===draft.preset && <Check/>}
            </span>
            <strong>{title}</strong><small>{caption}</small>
          </button>)}</div></>}
      </section>
    </div>
    {error && <p role="alert" className="editor-error">{error}</p>}
    <footer className="air-tools">
      <button className="secondary" onClick={()=>edit(initial)}><RotateCcw/> Сбросить</button>
      <button className="secondary" aria-pressed={library} onClick={()=>browse(!library)}>{library?"Назад":"Мои стили"}</button>
      <button className="secondary" onClick={()=>{browse(false);expand(library||!advanced)}}>{advanced&&!library?"К стилям":"Расширенные настройки"}</button>
      <button className="secondary" onClick={close} disabled={busy}>Отмена</button>
      <button className="primary" onClick={()=>void save()} disabled={busy}><Check/> Применить</button>
    </footer>
  </EditorDialog>;
}
