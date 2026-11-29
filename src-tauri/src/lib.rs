mod autostart;
pub mod config;
mod ipc;
mod process_priority;
mod sensors;
mod settings;
mod state;
mod tray;
mod window;

#[cfg(any(test, debug_assertions))]
pub mod integration_test;

use ipc::commands::{
    close_settings, get_autostart, get_settings, get_snapshot, open_settings, quit_app,
    set_click_through, set_view, update_settings,
};
use log::LevelFilter;
use state::{AppState, PollerHandle, PollerMsg};
use std::sync::{Arc, RwLock};
use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};
use tokio::sync::mpsc;

fn file_log_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let level = if cfg!(debug_assertions) {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };

    tauri_plugin_log::Builder::new()
        .targets([
            Target::new(TargetKind::Stdout),
            Target::new(TargetKind::LogDir { file_name: None }),
        ])
        .level(level)
        .max_file_size(5_000_000)
        .build()
}

fn base_builder() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        .plugin(file_log_plugin())
        .plugin(tauri_plugin_store::Builder::new().build())
}

#[cfg(all(debug_assertions, feature = "mcp-bridge"))]
fn with_optional_mcp_bridge(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.plugin(
        tauri_plugin_mcp_bridge::Builder::new()
            .bind_address("127.0.0.1")
            .build(),
    )
}

#[cfg(not(all(debug_assertions, feature = "mcp-bridge")))]
fn with_optional_mcp_bridge(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    process_priority::try_set_current_process_above_normal();
    sensors::gpu::restrict_dll_search_directories();

    with_optional_mcp_bridge(base_builder())
        .setup(|app| {
            settings::init(app.handle());
            window::init(app.handle());
            tray::init(app);

            #[cfg(feature = "lhm-measure")]
            sensors::cpu::init_measure_log(
                app.path().app_log_dir().expect("app log dir"),
            );
            let cpu = sensors::cpu::create();
            let gpu = sensors::gpu::create();

            let (tx, rx) = mpsc::channel::<PollerMsg>(8);
            let state = Arc::new(AppState {
                poller: PollerHandle { tx },
                last_tick: RwLock::new(None),
            });

            sensors::poller::spawn(app.handle().clone(), state.clone(), cpu, gpu, rx);
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            get_settings,
            update_settings,
            set_view,
            open_settings,
            close_settings,
            set_click_through,
            get_autostart,
            quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod file_logger {
    use super::file_log_plugin;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tauri::Manager;
    use tauri_utils::config::AppDirectoriesOverride;

    const MARKER: &str = "pc-temp-file-logger-registration-probe";

    #[test]
    fn rust_log_info_reaches_app_log_dir() {
        let log_root = std::env::temp_dir().join(format!(
            "pc-temp-file-logger-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock")
                .as_nanos()
        ));
        fs::create_dir_all(&log_root).expect("temp log root");

        let mut context = mock_context(noop_assets());
        context.config_mut().identifier = "com.pountzas.pctemp".into();
        context.config_mut().app.app_directories_override =
            Some(AppDirectoriesOverride::Root(log_root.clone()));

        let app = mock_builder()
            .plugin(file_log_plugin())
            .build(context)
            .expect("build mock app");

        log::info!(target: "pc_temp_lib::file_logger", "{MARKER}");

        let log_dir = app.path().app_log_dir().expect("app log dir");
        let log_file = log_dir.join("test.log");
        let contents = fs::read_to_string(&log_file).unwrap_or_default();
        assert!(
            contents.contains(MARKER),
            "expected {MARKER} in {:?}, got:\n{contents}",
            log_file
        );

        let _ = fs::remove_dir_all(&log_root);
    }
}
