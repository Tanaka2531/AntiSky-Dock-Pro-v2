use std::net::TcpListener;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tungstenite::{accept, Message};

static CLIENTS: OnceLock<Mutex<Vec<Sender<String>>>> = OnceLock::new();

fn clients() -> &'static Mutex<Vec<Sender<String>>> {
    CLIENTS.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn send_browser_command(payload: serde_json::Value) {
    let text = payload.to_string();
    if let Ok(mut list) = clients().lock() {
        list.retain(|tx| tx.send(text.clone()).is_ok());
    }
}

pub fn spawn_browser_ws_server(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(listener) = TcpListener::bind("127.0.0.1:47891") else {
            return;
        };

        for stream in listener.incoming().flatten() {
            let app_clone = app.clone();
            std::thread::spawn(move || {
                let _ = stream.set_read_timeout(Some(Duration::from_millis(80)));
                let Ok(mut ws) = accept(stream) else {
                    return;
                };

                let (tx, rx) = mpsc::channel::<String>();
                if let Ok(mut list) = clients().lock() {
                    list.push(tx);
                }

                // Request initial tab snapshot immediately upon connection
                let _ = ws.send(Message::Text(r#"{"cmd":"sync"}"#.to_string()));

                loop {
                    // Flush all outgoing commands from Dock -> Extension
                    while let Ok(out) = rx.try_recv() {
                        if ws.send(Message::Text(out)).is_err() {
                            return;
                        }
                    }

                    // Poll incoming messages from Extension -> Dock
                    match ws.read() {
                        Ok(Message::Text(txt)) => {
                            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt) {
                                let msg_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                match msg_type {
                                    "tabs" => {
                                        let _ = app_clone.emit("browser:tabs", &val);
                                    }
                                    "preview" => {
                                        let _ = app_clone.emit("browser:preview", &val);
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Ok(Message::Ping(p)) => {
                            let _ = ws.send(Message::Pong(p));
                        }
                        Ok(Message::Close(_)) => break,
                        Ok(_) => {}
                        Err(tungstenite::Error::Io(ref e))
                            if e.kind() == std::io::ErrorKind::WouldBlock
                                || e.kind() == std::io::ErrorKind::TimedOut =>
                        {
                            // Normal read timeout, continue loop
                        }
                        Err(_) => break,
                    }
                }
            });
        }
    });
}
