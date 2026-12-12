use crate::{
    artwork::{self, ArtworkIndex, Origin, Picture, Slot},
    credentials,
    db::Result,
    library::text_error,
    steamgrid::{Match, Page, Selected},
    with_database, AppState,
};
use serde::Serialize;
use tauri_plugin_dialog::DialogExt;

async fn background<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(text_error)?
}
async fn secret() -> Result<String> {
    background(|| {
        credentials::read()?
            .filter(|s| credentials::valid_key(s))
            .ok_or("Укажите ключ SteamGridDB в настройках Lumora.".into())
    })
    .await
}

#[tauri::command]
pub async fn art_key_status() -> Result<bool> {
    background(|| Ok(credentials::read()?.is_some_and(|s| credentials::valid_key(&s)))).await
}
#[tauri::command]
pub async fn art_set_key(key: Option<String>) -> Result<()> {
    background(move || match key.as_deref().map(str::trim) {
        Some(value) if !credentials::valid_key(value) => {
            Err("Вставьте ключ API SteamGridDB из профиля.".into())
        }
        value => credentials::update(value),
    })
    .await
}
#[tauri::command]
pub async fn art_test_key(state: tauri::State<'_, AppState>) -> Result<()> {
    let key = secret().await?;
    state.catalog.search(&key, "Half-Life 2").await?;
    Ok(())
}
#[tauri::command]
pub async fn art_search(
    state: tauri::State<'_, AppState>,
    ticket: String,
    query: String,
) -> Result<Vec<Match>> {
    state
        .catalog
        .latest(ticket, async {
            let key = secret().await?;
            state.catalog.search(&key, &query).await
        })
        .await
}
#[tauri::command]
pub async fn art_gallery(
    state: tauri::State<'_, AppState>,
    ticket: String,
    game: u32,
    slot: Slot,
    page: u32,
    motion: String,
) -> Result<Page> {
    state
        .catalog
        .latest(ticket, async {
            let key = secret().await?;
            state.catalog.gallery(&key, game, slot, page, &motion).await
        })
        .await
}
#[tauri::command]
pub fn art_cancel(state: tauri::State<'_, AppState>, ticket: String) {
    state.catalog.cancel(&ticket);
}
#[tauri::command]
pub async fn art_bind(
    state: tauri::State<'_, AppState>,
    id: String,
    game: u32,
) -> Result<ArtworkIndex> {
    if game == 0 {
        return Err("Неверный идентификатор SteamGridDB.".into());
    }
    with_database(state.inner().clone(), move |db| {
        db.match_art(&id, game)?;
        db.artwork()
    })
    .await
}
async fn save_selected(
    state: AppState,
    id: String,
    choice: Selected,
    only_empty: bool,
) -> Result<ArtworkIndex> {
    let root = artwork::cache_root(&state.directory);
    let bytes = state.catalog.download(&choice).await?;
    let slot = choice.slot;
    let picture = background(move || Picture::prepare(bytes, slot)).await?;
    with_database(state, move |db| {
        if db.art_match(&id)? != Some(choice.game) {
            return Err("Выбранное совпадение изменилось. Обновите список изображений.".into());
        }
        if only_empty {
            let index = db.artwork()?;
            if index.get(&id).is_some_and(|g| g.assets.contains_key(&slot)) {
                return Ok(index);
            }
        }
        db.set_picture(
            &root,
            &id,
            slot,
            picture,
            Origin {
                provider: choice.provider,
                provider_id: Some(choice.provider_id),
                credit: choice.credit,
            },
        )
    })
    .await
}
#[tauri::command]
pub async fn art_apply(
    state: tauri::State<'_, AppState>,
    id: String,
    token: String,
) -> Result<ArtworkIndex> {
    let choice = state.catalog.selected(&token)?;
    save_selected(state.inner().clone(), id, choice, false).await
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    index: ArtworkIndex,
    added: usize,
    failures: Vec<String>,
}
#[tauri::command]
pub async fn art_recommend(
    state: tauri::State<'_, AppState>,
    id: String,
    game: u32,
    ticket: String,
) -> Result<Recommendation> {
    state
        .catalog
        .latest(ticket, async {
            let key = secret().await?;
            fill(state.inner().clone(), id, game, key).await
        })
        .await
}

pub(crate) async fn import_art(state: AppState, id: String, app: u32) -> Result<()> {
    let key = secret().await?;
    let game = state.catalog.by_app(&key, app).await?;
    let target = id.clone();
    with_database(state.clone(), move |db| match db.art_match(&target)? {
        Some(existing) if existing != game => Err("Сохранено другое совпадение.".into()),
        Some(_) => Ok(()),
        None => db.match_art(&target, game),
    }).await?;
    fill(state, id, game, key).await.map(|_| ())
}

async fn fill(state: AppState, id: String, game: u32, key: String) -> Result<Recommendation> {
    let requested_id = id.clone();
    let mut index = with_database(state.clone(), move |db| {
        if db.art_match(&requested_id)? != Some(game) {
            return Err("Сначала выберите найденную игру.".into());
        }
        db.artwork()
    })
    .await?;
    let catalog = &state.catalog;
    let mut added = 0;
    let mut failures = vec![];
    for slot in Slot::ALL {
        if index.get(&id).is_some_and(|g| g.assets.contains_key(&slot)) {
            continue;
        }
        let result = async {
            let original_error = if let Some(original) =
                catalog.preferred_original(&key, game, slot).await
            {
                match save_selected(state.clone(), id.clone(), original, true).await
                {
                    Ok(index) => return Ok(Some(index)),
                    Err(error) => Some(error),
                }
            } else {
                None
            };
            let Some(choice) = catalog.recommended(&key, game, slot).await? else {
                return original_error.map_or(Ok(None), Err);
            };
            save_selected(state.clone(), id.clone(), choice, true)
                .await
                .map(Some)
        }
        .await;
        match result {
            Ok(Some(value)) => {
                index = value;
                added += 1;
            }
            Ok(None) => {}
            Err(e) => {
                let stop = e.contains("частоту")
                    || e.contains("ключ")
                    || e.contains("подключиться");
                failures.push(e);
                if stop {
                    break;
                }
            }
        }
    }
    failures.dedup();
    Ok(Recommendation {
        index,
        added,
        failures,
    })
}
#[tauri::command]
pub async fn art_pick_local(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
    slot: Slot,
) -> Result<Option<ArtworkIndex>> {
    let picture = background(move || {
        let file = app
            .dialog()
            .file()
            .add_filter("Изображения", &["png", "jpg", "jpeg", "webp", "gif", "ico"])
            .blocking_pick_file();
        file.map(|p| {
            p.into_path()
                .map_err(text_error)
                .and_then(|path| Picture::read(&path, slot))
        })
        .transpose()
    })
    .await?;
    let Some(picture) = picture else {
        return Ok(None);
    };
    let root = artwork::cache_root(&state.directory);
    with_database(state.inner().clone(), move |db| {
        db.set_picture(
            &root,
            &id,
            slot,
            picture,
            Origin {
                provider: "local",
                provider_id: None,
                credit: None,
            },
        )
        .map(Some)
    })
    .await
}
#[tauri::command]
pub async fn art_remove(
    state: tauri::State<'_, AppState>,
    id: String,
    slot: Slot,
) -> Result<ArtworkIndex> {
    with_database(state.inner().clone(), move |db| {
        db.forget_picture(&id, slot)
    })
    .await
}
#[tauri::command]
pub async fn art_clean(state: tauri::State<'_, AppState>) -> Result<usize> {
    let root = artwork::cache_root(&state.directory);
    with_database(state.inner().clone(), move |db| {
        db.prune_cache(&root, &db.artwork()?)
    })
    .await
}
