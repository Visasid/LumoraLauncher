import { bounds, effects, isLight, layer, transitions } from "./model";
import type { Kind, Profile, Controls } from "./model";
import { SettingField, SettingRange, SettingSelect, SettingSwitch } from "../components/SettingControls";
import { preset } from "./presets";
import { Dynamic } from "./Dynamic";

interface Props { draft:Profile; edit:(v:Profile)=>void; global:Controls }
type Group = Record<string,string|number>;
function fields<T extends Group>(group:T, change:(value:T)=>void){
  function put(key:keyof T,value:string|number){change({...group,[key]:value})}
  return {
    range(key:keyof T & string,label:string,unit="%"){
      const [min,max]=bounds[key]??[0,100];
      return <SettingRange key={key} label={label} value={Number(group[key])} min={min} max={max} unit={unit} change={n=>put(key,n)}/>;
    },
    color(key:keyof T,label:string){
      return <SettingField label={label}>{id=><input id={id} type="color" value={String(group[key])} onChange={e=>put(key,e.target.value)}/>}</SettingField>;
    },
    select(key:keyof T,label:string,options:Record<string,string>){
      return <SettingSelect label={label} value={String(group[key])} options={Object.entries(options)} change={v=>put(key,v)}/>;
    }
  };
}

export function Advanced({draft,edit,global}:Props){
  const {layers}=draft;
  const post=fields(draft.post,post=>edit({...draft,post}));
  const ui=fields(draft.ui,ui=>edit({...draft,ui}));
  const transition=fields(draft.transition,transition=>edit({...draft,transition}));
  const limit=[0,2,4,5,6][global.quality];
  function stack(lights:boolean){
    return (Object.keys(effects) as Kind[]).filter(k=>isLight(k)===lights).map(kind=>{
      const active=layers.find(l=>l.kind===kind);
      const change=(next:typeof active)=>edit({...draft,enabled:true,layers:!next?layers.filter(l=>l.kind!==kind):
        active?layers.map(l=>l.kind===kind?next:l):[...layers,next]});
      const f=active&&fields(active, change);
      return <section key={kind}>
        <SettingSwitch label={effects[kind]} value={!!active} disabled={!active&&layers.length>=6}
          change={v=>change(v?layer(kind):undefined)}/>
        {f&&<div className="air-params">
          {f.range("amount","Выраженность · "+effects[kind])}
          {f.range("speed","Скорость")}
          {f.range("density","Плотность")}
          {f.range("size",lights?"Радиус света":kind==="mist"?"Масштаб":"Размер частиц")}
          {!["mist","digital","caustics"].includes(kind)&&f.range("wind",lights?"Положение источника":"Направление ветра")}
          {f.color("color",lights?"Цвет света":"Цвет эффекта")}
        </div>}
      </section>;
    });
  }
  return <div className="air-advanced">
    <div className="air-tools"><strong>Слои · {layers.length} / 6</strong>
      <button className="secondary" onClick={()=>edit(preset(draft.preset).profile)}>Восстановить стиль</button></div>
    {(layers.length>3 || layers.length>limit) && <p className="settings-hint">Рекомендуем до трёх слоёв. При текущем качестве доступно до {limit}. Приоритет у первых включённых эффектов.</p>}
    <details><summary>Визуальные эффекты</summary>{stack(false)}</details>
    <details><summary>Освещение</summary>{stack(true)}</details>
    <details><summary>Постобработка</summary>
      <p className="settings-hint">Только для фона. Цвет и яркость текста не меняются.</p>
      {post.range("tone","Тонирование")}{!!draft.post.tone&&post.color("tint","Оттенок")}
      {post.range("brightness","Яркость")}{post.range("contrast","Контраст")}
      {post.range("saturation","Насыщенность")}{post.range("temperature","Температура")}
      {post.range("vignette","Виньетка")}{post.range("grain","Зерно")}{post.range("glow","Свечение")}
      {post.range("crt","Линии кинескопа")}
      <p className="settings-hint">Экспериментальная оптика доступна с высокого качества. Может снижать плавность видео.</p>
      {post.range("aberration","Цветовое расхождение")}{post.range("vhs","Помехи VHS")}
      {post.range("pixel","Пикселизация")}{post.range("water","Подводное искажение")}
    </details>
    <details><summary>Интерфейс</summary>
      {ui.range("strength","Выраженность стиля")}
      {!!draft.ui.strength&&<>
        {ui.color("accent","Акцент")}{ui.color("secondary","Второй акцент")}{ui.color("glass","Цвет стекла")}
        {ui.range("transparency","Прозрачность стекла")}{ui.range("edge","Грани")}
        {ui.range("glow","Свечение кнопок")}{ui.range("radius","Скругление"," пикс.")}
        {ui.select("frame","Рамка",{standard:"Lumora",halo:"Ореол",line:"Тонкая"})}
        {ui.select("progress","Полосы прогресса",{standard:"Lumora",gradient:"Градиент",segments:"Сегменты"})}
        {ui.select("heading","Заголовок",{standard:"Lumora",classic:"Классический",modern:"Современный",wide:"Широкий"})}
      </>}
    </details>
    <details><summary>Переходы</summary>
      {transition.select("kind","При выборе игры",transitions)}
      {draft.transition.kind!=="standard"&&<>
        {transition.range("duration","Длительность"," мс")}{transition.range("amount","Интенсивность перехода")}
      </>}
    </details>
    <Dynamic draft={draft} edit={edit}/>
  </div>;
}
