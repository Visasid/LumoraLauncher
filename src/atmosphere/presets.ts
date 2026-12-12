import { initial, layer, presetIds } from "./model.ts";
import type { Kind, Profile } from "./model.ts";

type Recipe = [string,string,string,string,string,number,Profile["transition"]["kind"],
  [Kind,number,string?,number?][],Partial<Profile["post"]>,Partial<Profile["ui"]>?];
const recipes:Recipe[]=[
  ["Стандартный","Без эффектов","rpg","#c4b5fd","#f4ecff",100,"standard",[],{}],
  ["Минимализм","Чистый свет и грани","racing","#ff5567","#fff7ed",122,"light",[["flare",45,"#fff5dc"]],{contrast:109,glow:10},{transparency:76,frame:"line"}],
  ["Постапокалипсис","Пыль и янтарная дымка","western","#bfad68","#a2af88",83,"dust",[["mist",62,"#9aa88a",24],["dust",85,"#ffe3a0"]],{tone:34,saturation:56,grain:62,vignette:65},{transparency:30}],
  ["Хоррор","Холодный туман и дождь","horror","#90a8cf","#d0d8ea",92,"darkness",[["rain",78],["mist",58,"#97adc8",26]],{tint:"#263956",tone:56,brightness:78,grain:46,vignette:95,saturation:50},{transparency:28}],
  ["Киберпанк","Дождь и неоновый свет","cyber","#ff64cb","#65edff",84,"digital",[["rain",85,"#abeaff",75],["neon",93,"#ff159a"],["digital",67,"#49fcff"]],{tint:"#47208f",tone:52,contrast:116,aberration:43},{glow:85,frame:"halo",progress:"gradient"}],
  ["Подводный","Солнечные лучи и пузырьки","survival","#37dfe5","#a6fff5",78,"water",[["plankton",89,"#9ffcff"],["rays",68,"#93fff1",33],["bubbles",73,"#c9ffff"],["caustics",66,"#b2ffff",30]],{tint:"#006ca6",tone:85,temperature:8,vignette:61,water:44},{glass:"#287dc8",transparency:72,progress:"gradient"}],
  ["Фэнтези","Тёплые светлячки и магия","rpg","#ecc27d","#b5a2ff",74,"mist",[["fireflies",98,"#fff18a",38],["mist",44,"#bfa4f6"],["light",50,"#ffb54b"]],{tone:17,glow:32,vignette:42},{heading:"classic",frame:"halo",glow:70}],
  ["Уют","Тёплый вечер и лепестки","strategy","#ffb574","#ffd5a3",116,"fade",[["petals",68,"#ffdfca",35],["light",65,"#ffb361"]],{temperature:91,tone:21,glow:15},{radius:19}],
  ["Зима","Снег и морозная дымка","survival","#9fcfff","#e1f6ff",86,"snow",[["snow",96,"#ffffff",60],["mist",49,"#afcfff",22]],{temperature:5,tone:42,glow:26,saturation:72}],
  ["Космос","Звёзды и глубокий индиго","space","#978fff","#a5ecff",94,"fade",[["stars",96,"#e2edff",17],["space",74,"#97aaff",22],["neon",42,"#4043ee",17]],{tint:"#111562",tone:56,vignette:74},{glow:58,heading:"wide"}],
  ["Ретро","Плёнка и кинескоп","racing","#f8a693","#a8d1a5",112,"crt",[],{grain:76,crt:82,saturation:69,vhs:38,temperature:68},{frame:"line",progress:"segments"}],
  ["Индустрия","Сталь, пепел и искры","western","#ff924c","#9baac0",87,"dust",[["sparks",96,"#ff9c38",72],["ash",63,"#e7d3ba"],["flare",42,"#ffd8a0"]],{tint:"#435671",tone:43,contrast:116,grain:26},{glass:"#647084",radius:8}],
  ["Пиксели","Световые кубики","strategy","#85e69c","#ffe986",97,"pixels",[["pixels",86,"#ffe893",34]],{pixel:22,saturation:110},{radius:4,progress:"segments",frame:"line"}],
];
export const presets=recipes.map(([title,caption,image,accent,secondary,curve,kind,list,post,ui],i)=>{
  const profile:Profile={...initial,enabled:i!==0,preset:presetIds[i],curve,
    layers:list.map(([name,amount,color,speed])=>layer(name,color,amount,speed)),
    transition:{...initial.transition,kind,duration:kind==="light"?240:450},
    post:{...initial.post,tint:accent,...post},
    ui:{...initial.ui,strength:i?86:0,accent,secondary,glass:accent,...ui}};
  return {title,caption,image,profile,cost:!i?"Нет":list.length>2?"Выше":list.length<2?"Низкая":"Средняя"};
});
export const preset=(id:string)=>presets.find(p=>p.profile.preset===id)??presets[0];

const hints: [string,RegExp][]=[
  ["ocean",/underwater|ocean|aquatic|подвод|океан|глубин|морск/],
  ["waste",/post.?apocal|постапок|пустош|радиац|аномал/],
  ["winter",/winter|snow|icebound|arctic|зимн|сне[гж]|мороз/],
  ["cyber",/cyber|neon|futuris|кибер|неон|футур/],
  ["horror",/horror|psychological|хоррор|ужас|кошмар/],
  ["space",/space|galaxy|orbit|косм|галакт|орбит/],
  ["pixel",/pixel|8.bit|пиксел/],["retro",/retro|ретро|аркад/],
  ["industrial",/industr|factory|индустр|завод/],
  ["fantasy",/fantasy|medieval|фэнтези|магич|королевств|средневек/],
  ["cozy",/cozy|farming|relaxing|ферм|уют/],["minimal",/minimal|parkour|паркур|минимал/],
];
// Hints are suggestions only, never game-specific renderer branches.
const catalog:Record<number,string>={264710:"ocean",1233570:"minimal",4500:"waste",223710:"horror",
  413150:"cozy",105600:"pixel",220:"industrial",1091500:"cyber",305620:"winter"};
export function recommend(text:string,app?:number,color?:string){
  const match=hints.find(([,pattern])=>pattern.test(text.toLowerCase()));
  if(app && catalog[app])return preset(catalog[app]);
  if(match)return preset(match[0]);
  if(color && /^#[0-9a-f]{6}$/i.test(color)){
    const rgb=parseInt(color.slice(1),16);
    if((rgb>>16)<60 && ((rgb>>8)&255)>170 && (rgb&255)>185)return preset("ocean");
  }
  return presets[0];
}
