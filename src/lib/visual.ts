export interface CardDisplay {
  titles: "overlay" | "below" | "focus" | "hidden";
  genre: boolean;
  source: boolean;
  favorite: boolean;
  time: boolean;
  progress: boolean;
  completed: boolean;
}

export interface VisualPreferences {
  carousel: "wide" | "poster" | "icon";
  carouselScale: number;
  background: "animated" | "static" | "solid" | "custom";
  headings: "classic" | "manrope" | "golos";
  library: CardDisplay;
  home: CardDisplay;
}

const library: CardDisplay = {
  titles: "overlay", genre: true, source: false, favorite: true, time: false, progress: true, completed: true,
};
export const visualDefaults: VisualPreferences = {
  carousel: "wide",
  carouselScale: 100,
  background: "animated", headings: "classic", library, home: { ...library, genre: false, progress: false },
};

function wallpaperRequest(value?: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("lumora-wallpaper", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("images");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction("images", value ? "readwrite" : "readonly");
      const images = transaction.objectStore("images");
      const request = value ? images.put(value, "wallpaper") : images.get("wallpaper");
      transaction.oncomplete = () => {
        db.close();
        resolve(value ?? request.result);
      };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}

export const loadWallpaper = () => wallpaperRequest();

export async function saveWallpaper(file: File) {
  if (file.size > 32 * 1024 * 1024) throw Error("Выберите изображение размером до 32 МиБ.");
  const bitmap = await createImageBitmap(file).catch(() => { throw Error("Не удалось открыть изображение."); });
  try {
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error("Предпросмотр изображений недоступен.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL("image/webp", .88);
    await wallpaperRequest(image);
    return image;
  } finally {
    bitmap.close();
  }
}
