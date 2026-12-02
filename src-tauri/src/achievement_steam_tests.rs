use super::{icon_url, parse_accounts, AchievementProvider, Steam};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
};

fn server(responses: Vec<(&'static str, u16, &'static str)>) -> (Steam, thread::JoinHandle<()>) {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    let steam = Steam::with_base(format!("http://{address}/").parse().unwrap()).unwrap();
    let worker = thread::spawn(move || {
        for (path, status, body) in responses {
            let (mut stream, _) = socket.accept().unwrap();
            let mut reader = BufReader::new(&mut stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("GET /") && line.contains(path), "{line}");
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
            }
            let reason = if status == 200 { "OK" } else { "Error" };
            write!(stream,"HTTP/1.1 {status} {reason}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        }
    });
    (steam, worker)
}

#[tokio::test]
async fn achievement_steam_provider_contract_localization_progress_and_rarity() {
    let (steam, worker) = server(vec![
        (
            "GetSchemaForGame/v2/?key=test&appid=440&l=russian",
            200,
            r#"{"game":{"gameName":"Example","availableGameStats":{"achievements":[{"name":"X","displayName":"Секрет","hidden":1}]}}}"#,
        ),
        (
            "GetSchemaForGame/v2/?key=test&appid=440&l=english",
            200,
            r#"{"game":{"availableGameStats":{"achievements":[{"name":"X","displayName":"Secret","description":"Climb to the top"}]}}}"#,
        ),
        (
            "GetPlayerAchievements/v1/?key=test&appid=440&steamid=76561198000000001&l=russian",
            200,
            r#"{"playerstats":{"success":true,"achievements":[{"apiname":"X","achieved":1,"unlocktime":0},{"apiname":"Y","achieved":0}]}}"#,
        ),
        (
            "GetGlobalAchievementPercentagesForApp/v2/?gameid=440",
            200,
            r#"{"achievementpercentages":{"achievements":[{"name":"X","percent":"0.85"},{"name":"Y","percent":50}]}}"#,
        ),
    ]);
    let definitions = steam.definitions("test", 440).await.unwrap();
    assert_eq!(definitions[0].title, "Секрет");
    assert_eq!(definitions[0].description, "Climb to the top");
    assert!(definitions[0].secret);
    let progress = steam
        .progress("test", 440, "76561198000000001")
        .await
        .unwrap();
    assert!(progress[0].earned);
    assert_eq!(progress[0].earned_at, None);
    assert!(!progress[1].earned);
    assert_eq!(steam.rarity(440).await.unwrap()["X"], 0.85);
    worker.join().unwrap();
}

#[tokio::test]
async fn achievement_steam_provider_reports_private_invalid_empty_and_unavailable() {
    let (steam, worker) = server(vec![
        (
            "GetPlayerSummaries/v2",
            200,
            r#"{"response":{"players":[{"steamid":"76561198000000001","personaname":"Account","communityvisibilitystate":1}]}}"#,
        ),
        ("GetSchemaForGame/v2", 403, "{}"),
        ("GetPlayerAchievements/v1", 403, "{}"),
        (
            "GetSchemaForGame/v2",
            200,
            r#"{"game":{"gameName":"No achievements"}}"#,
        ),
        ("GetGlobalAchievementPercentagesForApp/v2", 429, "{}"),
    ]);
    assert!(
        !steam
            .account("test", "76561198000000001")
            .await
            .unwrap()
            .public
    );
    let error = steam.definitions("PRIVATE_KEY", 440).await.unwrap_err();
    assert!(error.contains("ключ") && !error.contains("PRIVATE_KEY"));
    assert!(steam
        .progress("test", 440, "76561198000000001")
        .await
        .unwrap_err()
        .contains("Игровая"));
    assert!(steam.definitions("test", 440).await.unwrap().is_empty());
    assert!(steam.rarity(440).await.unwrap_err().contains("частоту"));
    worker.join().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let offline = Steam::with_base(format!("http://{address}/").parse().unwrap()).unwrap();
    assert!(offline.rarity(440).await.unwrap_err().contains("кеш"));
}

#[test]
fn achievement_steam_provider_local_accounts_and_icon_scope() {
    let accounts = parse_accounts(
        r#""users" {
      "76561198000000001" { "AccountName" "account1" "PersonaName" "one" }
      "76561198000000002" { "AccountName" "account2" "PersonaName" "two" }
      "invalid" { "PersonaName" "bad" }
    }"#,
    );
    assert_eq!(accounts.len(), 2);
    assert!(accounts
        .iter()
        .any(|entry| entry.id == "76561198000000002" && entry.name == "two"));
    assert!(icon_url(
        440,
        "https://shared.steamstatic.com/community_assets/images/apps/440/c0ffee123456.jpg"
    )
    .is_some());
    assert!(icon_url(
        441,
        "https://shared.steamstatic.com/community_assets/images/apps/440/c0ffee123456.jpg"
    )
    .is_none());
    assert!(icon_url(
        440,
        "https://steamstatic.invalid/community_assets/images/apps/440/c0ffee123456.jpg"
    )
    .is_none());
}
