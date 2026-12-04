//! Append-only LHM poll / health metrics for cold-start measurement (#89).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static LOG_PATH: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn log_state() -> &'static Mutex<Option<PathBuf>> {
    LOG_PATH.get_or_init(|| Mutex::new(None))
}

/// Call once from app setup with the Tauri app log directory.
pub fn init_log_dir(log_dir: PathBuf) {
    let path = log_dir.join("lhm-measure.log");
    if let Ok(mut guard) = log_state().lock() {
        *guard = Some(path);
    }
}

/// Writes one line to `lhm-measure.log` and mirrors at INFO on target `lhm_measure`.
pub fn write(line: &str) {
    log::info!(target: "lhm_measure", "{line}");
    let Ok(guard) = log_state().lock() else {
        return;
    };
    let Some(path) = guard.as_ref() else {
        return;
    };
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}
