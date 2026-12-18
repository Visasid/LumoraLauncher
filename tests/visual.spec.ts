import { expect, test } from "@playwright/test";

test("preserves card proportions and independent presentation, search and custom wallpaper", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("lumora.boot", "1"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Разделы", exact: true });
  await nav.getByRole("button", { name: "Библиотека", exact: true }).click();
  const library = page.locator(".library-page");
  const background = page.locator(".lumora-ambient");
  await expect(background).toHaveAttribute("data-mode", "animated");
  const wavePosition = () => background.evaluate(node => getComputedStyle(node, "::before").transform);
  const start = await wavePosition();
  await expect.poll(wavePosition).not.toBe(start);
  const query = library.getByRole("textbox", { name: "Поиск по библиотеке", exact: true });
  await query.fill("xx-no-such-game-xx");
  await expect(library.getByText("Ничего не найдено")).toBeVisible();
  await library.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect(library.locator(".poster")).toHaveCount(8);

  await nav.getByRole("button", { name: "Настройки", exact: true }).click();
  const appearance = page.getByRole("navigation", { name: "Категории настроек" }).getByRole("button", { name: "Оформление", exact: true });
  await appearance.click();
  const visual = page.locator('[data-settings-category="appearance"]');
  const backdrop = visual.getByRole("combobox", { name: "Фон Lumora" });
  await backdrop.selectOption("static");
  await expect(background).toHaveAttribute("data-mode", "static");
  expect(await background.evaluate(node => getComputedStyle(node, "::before").animationName)).toBe("none");
  await visual.getByRole("combobox", { name: "Шрифт заголовков разделов" }).selectOption("golos");
  await expect(page.locator(".settings-page h1")).toHaveCSS("font-family", /Golos Text/);
  expect(await page.evaluate(async () => (await document.fonts.load('600 18px "Golos Text"', "Библиотека")).length)).toBeGreaterThan(0);
  const buffer = await page.screenshot();
  await visual.locator('input[type="file"]').setInputFiles({ name: "preview.png", mimeType: "image/png", buffer });
  await expect(background).toHaveAttribute("data-mode", "custom");
  await expect(background.locator("img")).toHaveAttribute("src", /^data:image\/webp/);

  const list = visual.locator("details").filter({ hasText: "Карточки библиотеки" });
  const home = visual.locator("details").filter({ hasText: "Карусель на главной" });
  await list.locator("summary").click();
  await list.getByRole("combobox", { name: "Названия игр" }).selectOption("hidden");
  await home.locator("summary").click();
  await home.getByRole("combobox", { name: "Названия игр" }).selectOption("below");

  await nav.getByRole("button", { name: "Главная", exact: true }).click();
  const tile = page.locator(".tile").first();
  await expect(tile).toHaveAttribute("data-titles", "below");
  await expect(page.locator(".home-tile-item > .card-caption").first()).toBeVisible();
  await expect(tile).toHaveCSS("aspect-ratio", "92 / 43");
  await page.keyboard.press("F10");
  await expect(page.locator(".gamepad-mode")).toBeVisible();
  await expect(tile).toHaveCSS("aspect-ratio", "92 / 43");
  await page.keyboard.press("F10");
  await page.reload();
  await nav.getByRole("button", { name: "Библиотека", exact: true }).click();
  await expect(background).toHaveAttribute("data-mode", "custom");
  await expect(background.locator("img")).toHaveAttribute("src", /^data:image\/webp/);
  await expect(library.locator(".poster").first()).toHaveAttribute("data-titles", "hidden");
  await expect(library.locator(".poster").first()).toHaveAccessibleName(/\S/);
});

test("compact home formats and collection icons share the correct artwork", async ({page}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem("lumora.boot", "1");
    const games = ["Orion", "Red Planet"].map(title => ({
      id:title, title, genre:"", subtitle:"", description:"", chapter:"", year:"", wordmark:"",
      hero:"/art/rpg.webp", cover:"/art/rpg-cover.webp", accent:"#ab92ee", favorite:false,
    }));
    const asset = (letter:string) => ({thumbnail:letter.repeat(64)+"-thumb.webp"});
    const data = {
      games, selectedId:"Orion", settings:{startup:"off", transitions:false}, appearance:{},
      artwork:{Orion:{assets:{wide:asset("a"),grid:asset("b"),icon:asset("c")}}},
      library:{entries:{},collections:[{id:"test",name:"Space",gameIds:["Orion"]}],sessions:[],totals:{},pinned:[],hidden:[]},
    };
    Object.assign(window,{isTauri:true,__TAURI_INTERNALS__:{
      metadata:{currentWindow:{label:"main"}}, transformCallback:()=>1,
      convertFileSrc:(path:string)=>path.includes("cccc")?"/brand/symbol.svg":path.includes("bbbb")?"/art/space-cover.webp":"/art/rpg-cover.webp",
      invoke:async(cmd:string)=>{
        if(cmd==="bootstrap")return data;
        if(cmd==="plugin:path|resolve_directory")return "/fixture";
        if(cmd==="update_info")return {version:"0.6.0",releases:null};
      }
    }});
  });
  await page.goto("/");
  const nav = (name:string)=>page.getByRole("navigation",{name:"Разделы",exact:true}).getByRole("button",{name,exact:true}).click();
  const tile = page.locator(".tile").first();
  await expect(tile).toHaveCSS("aspect-ratio","92 / 43");
  const original = (await tile.boundingBox())!.width;
  for(const format of ["wide","poster","icon"]){
    await nav("Настройки");
    await page.getByRole("navigation",{name:"Категории настроек"}).getByText("Оформление",{exact:true}).click();
    await page.getByText("Карусель на главной",{exact:true}).click();
    const scale = page.getByRole("slider",{name:"Размер карточек на главной"});
    if(format==="wide") {
      await expect(scale).toHaveValue("100");
      await scale.press("End");
    }
    await page.getByLabel("Вид игр на главной",{exact:true}).selectOption(format);
    await expect(scale).toHaveValue("140");
    await nav("Главная");
    if(format==="wide")expect((await tile.boundingBox())!.width).toBeCloseTo(original*1.4,1);
    await expect(tile.locator("img").first()).toHaveAttribute("src",format==="icon"?"/brand/symbol.svg":format==="wide"?"/art/rpg-cover.webp":"/art/space-cover.webp");
    for(const mode of ["desktop","gamepad"]){
      if(mode==="gamepad"){
        await page.keyboard.press("F10");
        await expect(page.locator(".gamepad-mode")).toBeVisible();
      }
      const box = (await tile.boundingBox())!;
      expect(box.width/box.height).toBeCloseTo(format==="icon"?1:format==="wide"?92/43:2/3,2);
      expect((await page.locator(".tile-slot").first().boundingBox())?.width).toBe(box.width);
    }
    await page.keyboard.press("F10");
    await expect(page.locator(".gamepad-mode")).toHaveCount(0);
  }
  await expect(page.locator(".tile").last().locator(".game-icon")).toHaveText("RP");
  await nav("Коллекции");
  for(const name of ["Новая коллекция","Редактировать коллекцию"]){
    if(name.startsWith("Редактировать"))await page.getByLabel("Коллекция",{exact:true}).selectOption("test");
    await page.getByRole("button",{name,exact:true}).click();
    await expect(page.locator(".collection-checks img")).toHaveAttribute("src","/brand/symbol.svg");
    await page.getByLabel("Найти игру",{exact:true}).fill("planet");
    await expect(page.locator(".collection-checks .game-icon")).toHaveText("RP");
    await page.keyboard.press("Escape");
  }
});
