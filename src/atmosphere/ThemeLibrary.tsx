import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Upload } from "lucide-react";
import type { Profile } from "./model";
import { theme, importTheme } from "./themes";
import type { Theme } from "./themes";

export function Themes({draft,edit,visible}:{draft:Profile;edit:(p:Profile)=>void;visible:boolean}){
  const [items,list]=useState<Theme[]>();
  const [name,rename]=useState("Мой стиль");
  const [index,select]=useState(-1);
  const [message,note]=useState("");
  const [busy,setBusy]=useState(false);
  const [confirm,ask]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!visible || items)return;
    let alive=true;
    void invoke<unknown[]>("atmosphere_library",{themes:null}).then(data=>{
      if(alive)list(data.map(theme));
    }).catch(e=>{if(alive)note(String(e))});
    return ()=>{alive=false};
  },[visible,items]);
  useEffect(()=>ask(false),[visible,index]);
  if(!visible)return null;
  const selected=items?.[index];
  function load(t:Theme,i:number){
    select(i);rename(t.name);edit(t.profile);ask(false);
    note("Стиль открыт для просмотра. Чтобы изменить игру, нажмите «Применить».");
  }
  async function run(action:()=>Promise<void>){
    setBusy(true);note("");ask(false);
    try{await action()}catch(e){note(String(e))}finally{setBusy(false)}
  }
  function save(mode:"new"|"update"|"remove"){
    if(!items)return;
    void run(async()=>{
      const themes=[...items];
      let i=-1;
      if(mode==="remove")themes.splice(index,1);
      else{
        i=mode==="new"?themes.length:index;
        let title=name.trim();
        const taken=()=>themes.some((t,k)=>i!==k && t.name.toLowerCase()===title.toLowerCase());
        if(mode==="new"){
          for(let n=2;taken();n++)title=name.trim().slice(0,43)+" ("+n+")";
        }else if(taken())throw Error("Такое название уже занято.");
        themes[i]=theme({version:1,name:title,profile:draft});
      }
      await invoke("atmosphere_library",{themes});
      list(themes);select(i);rename(themes[i]?.name??"Мой стиль");
      note(mode==="remove"?"Стиль удалён. Оформление игр сохранено.":"Стиль сохранён. Его можно выбрать в оформлении другой игры.");
    });
  }
  return <div className="air-themes">
    <h3>Мои стили · {items?.length??"…"}/50</h3>
    <p>Сохраните текущий вариант или откройте стиль для редактирования. У каждой игры своя копия.</p>
    <fieldset disabled={busy}>
      <select aria-label="Сохранённые стили" value={index} onChange={e=>{
        const i=Number(e.target.value);
        if(items?.[i])load(items[i],i);else{select(-1);rename("Мой стиль");note("")}
      }}>
        <option value={-1}>Новый стиль</option>
        {items?.map((t,i)=><option key={i} value={i}>{t.name}</option>)}
      </select>
      <input value={name} aria-label="Название стиля" maxLength={48} onChange={e=>rename(e.target.value)}/>
      <div className="air-tools">
        <button className="secondary" disabled={!items||items.length>=50} onClick={()=>save("new")}>{selected?"Создать копию":"Сохранить стиль"}</button>
        {selected && <>
          <button className="secondary" onClick={()=>save("update")}>Обновить стиль</button>
          <button className="secondary" onClick={()=>confirm?save("remove"):ask(true)}>{confirm?"Подтвердить удаление":"Удалить"}</button>
        </>}
      </div>
      <p>Файл .lumoratheme содержит название и настройки эффектов. Фон и музыка остаются на вашем устройстве.</p>
      <div className="air-tools">
        <input type="file" ref={input} hidden accept=".lumoratheme" onChange={e=>{
          const file=e.target.files?.[0];e.target.value="";
          if(file)void run(async()=>{
            if(file.size>32768||!file.name.toLowerCase().endsWith(".lumoratheme"))throw Error("Выберите файл .lumoratheme размером до 32 КБ.");
            load(importTheme(await file.text()),-1);
          })
        }}/>
        <button className="secondary" onClick={()=>input.current?.click()}><Upload/> Импорт</button>
        <button className="secondary" onClick={()=>void run(async()=>{
          const content=JSON.stringify(theme({version:1,name,profile:draft}));
          if(await invoke("atmosphere_export",{content}))note("Стиль экспортирован.");
        })}><Download/> Экспорт</button>
      </div>
    </fieldset>
    <p role="status">{message}</p>
  </div>;
}
