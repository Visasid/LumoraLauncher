import { parseProfile, record } from "./model.ts";
import type { Profile } from "./model.ts";

export interface Theme { version:1; name:string; profile:Profile }
export function theme(value:unknown):Theme {
  if(!record(value) || value.version!==1 || Object.keys(value).length!==3 ||
    !Object.hasOwn(value,"profile") || !Object.hasOwn(value,"name"))
    throw Error("Неизвестный формат оформления.");
  if(typeof value.name!=="string" || !/^[\p{L}\p{N} ._()–—-]{1,48}$/u.test(value.name) || !value.name.trim())
    throw Error("Введите название до 48 символов. Используйте буквы, цифры, пробелы, точки, скобки и тире.");
  return {version:1,name:value.name.trim(),profile:parseProfile(value.profile)};
}
export function importTheme(text:string){
  if(new TextEncoder().encode(text).length>32768)throw Error("Размер файла превышает 32 КБ.");
  let data:unknown;
  try { data=JSON.parse(text) } catch { throw Error("Файл повреждён."); }
  return theme(data);
}
