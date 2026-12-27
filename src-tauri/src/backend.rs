//! Only the parent receives the API secret. Closing stdin triggers FastAPI lifespan shutdown.
use serde::Deserialize;
use std::{
    io::{self, BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
pub struct Session {
    pub profile: PathBuf,
    pub port: u16,
    pub key: String,
    pub renderer: String,
    #[cfg(target_os = "macos")]
    pub store: [u8; 16],
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Startup {
    Session(Session),
    Failed { error: String },
    Existing { action: String },
}

impl Session {
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

#[derive(Deserialize, Debug)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Event {
    Ready,
    Hide,
    Quit,
    Confirm,
    Activate,
}

pub struct Backend {
    child: Mutex<Child>,
    pipe: Mutex<Option<ChildStdin>>,
}

pub type Connection = (Backend, Session, mpsc::Receiver<Event>);

fn command() -> io::Result<Command> {
    let path = std::env::current_exe()?.with_file_name(if cfg!(windows) {
        "dokky-backend.exe"
    } else {
        "dokky-backend"
    });
    #[cfg(debug_assertions)]
    {
        if let Some(python) = std::env::var_os("DOKKY_PYTHON") {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../backend")
                .canonicalize()?;
            let mut cmd = Command::new(python);
            cmd.current_dir(&root)
                .env("PYTHONPATH", &root)
                .env("PYTHONUTF8", "1")
                .args(["-m", "koddi.desktop.sidecar"]);
            return Ok(cmd);
        }
    }
    Ok(Command::new(path))
}

impl Backend {
    pub fn start() -> io::Result<Option<Connection>> {
        let mut cmd = command()?;
        #[cfg(target_os = "linux")]
        crate::linux::restore_child_renderer(&mut cmd);
        if std::env::args_os().any(|arg| arg == "--prefer-software") {
            cmd.arg("--prefer-software");
        }
        if !cfg!(debug_assertions) {
            cmd.stderr(Stdio::null());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .env("DOKKY_SIDECAR", "1")
            .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
            .spawn()?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let backend = Backend {
            child: Mutex::new(child),
            pipe: Mutex::new(Some(stdin)),
        };
        let (ready, startup) = mpsc::sync_channel(1);
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut lines = BufReader::new(stdout).lines();
            if let Some(Ok(line)) = lines.next() {
                if let Ok(session) = serde_json::from_str::<Startup>(&line) {
                    if ready.send(session).is_err() {
                        return;
                    }
                    drop(ready);
                    for line in lines.map_while(Result::ok) {
                        if let Ok(event) = serde_json::from_str(&line) {
                            if tx.send(event).is_err() {
                                break;
                            }
                        }
                    }
                }
            }
        });
        let result = startup.recv_timeout(Duration::from_secs(60));
        match result {
            Ok(Startup::Existing {action}) if action=="activated" => Ok(None),
            Ok(Startup::Failed {error}) if error=="newer" => Err(io::Error::other(
                "Эти данные уже открывались в более новой версии Докки. Запустите её или установите обновление."
            )),
            Ok(Startup::Session(session))
                if session.key.len() == 64
                    && session.port != 0
                    && session.profile.is_absolute() =>
            {
                Ok(Some((backend, session, rx)))
            }
            _ => {
                backend.shutdown();
                Err(io::Error::other("Не удалось запустить API Докки"))
            }
        }
    }

    fn send(&self, command: &[u8]) -> io::Result<()> {
        self.pipe
            .lock()
            .unwrap()
            .as_mut()
            .ok_or_else(|| io::Error::other("Сервер уже завершён"))?
            .write_all(command)
    }

    pub fn request_close(&self, tray: bool) -> io::Result<()> {
        self.send(if tray { b"close\n" } else { b"quit\n" })
    }

    pub fn interactive(&self) -> io::Result<()> {
        self.send(b"interactive\n")
    }

    #[cfg(windows)]
    pub fn renderer_failed(&self) {
        let _ = self.send(b"renderer-failed\n");
    }

    pub fn shutdown(&self) {
        if let Some(mut pipe) = self.pipe.lock().unwrap().take() {
            let _ = pipe.write_all(b"stop\n");
        }
        let mut child = self.child.lock().unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while let Ok(None) = child.try_wait() {
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            thread::sleep(Duration::from_millis(40));
        }
    }
}

impl Drop for Backend {
    fn drop(&mut self) {
        self.shutdown();
    }
}
