//! AoDesk backend. Modules:
//! - `ssh`: SSH connections, shells, SFTP (`ssh::sftp`) and tunnels (`ssh::tunnel`)
//! - `terminal`: local shells, terminal state shared with SSH tabs, output logging
//! - `config`: saved sessions, JSON storage, import/export
//! - `desktop`: tray, updates, local files and clipboard
//! - `http`: the API client (Postman-like)

mod config;
mod db;
mod macros;
mod redis;
mod desktop;
mod http;
mod ssh;
mod remote_term;
mod terminal;
mod websocket;

use config::{importer, sessions};
use desktop::{local_fs, tray, update};
use ssh::{sftp, tunnel};

use tauri::{Manager, WindowEvent};

/// Converts any displayable error into the String error type used by Tauri commands.
pub(crate) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// The app was called "aotun" before 0.2.0. Its "start with Windows" entry is named after the app,
/// so replace the old entry with one for the current name, keeping the user's choice.
#[cfg(all(windows, not(debug_assertions)))]
fn migrate_autostart(app: &tauri::AppHandle) {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use tauri_plugin_autostart::ManagerExt;
    const OLD_NAME: &str = "aotun";
    const NO_WINDOW: u32 = 0x0800_0000;
    if app.package_info().name == OLD_NAME {
        return;
    }
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let reg = |args: &[&str]| {
        Command::new("reg")
            .args(args)
            .creation_flags(NO_WINDOW)
            .output()
    };
    let had_old = reg(&["query", key, "/v", OLD_NAME])
        .map(|o| o.status.success())
        .unwrap_or(false);
    if had_old {
        let _ = reg(&["delete", key, "/v", OLD_NAME, "/f"]);
    }
    // Re-register when on, so the entry points at this executable (the install folder may have changed).
    if had_old || app.autolaunch().is_enabled().unwrap_or(false) {
        let _ = app.autolaunch().enable();
    }
}

/// Command-line flag passed by the OS autostart entry: start hidden in the tray.
const MINIMIZED_FLAG: &str = "--minimized";

pub(crate) fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        // Must be first: a second launch just brings the running app forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![MINIMIZED_FLAG]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .manage(terminal::AppState::default())
        .manage(sftp::Transfers::default())
        .manage(tunnel::Tunnels::default())
        .manage(http::HttpState::default())
        .manage(desktop::nettools::NetRuns::default())
        .manage(websocket::Sockets::default())
        .manage(db::Databases::default())
        .manage(redis::RedisConns::default())
        .manage(macros::MacroShells::default())
        .setup(|app| {
            ssh::hostkey::init(app.handle());
            config::store::migrate_secrets(app.handle());
            tray::create(app.handle())?;
            if !std::env::args().any(|a| a == MINIMIZED_FLAG) {
                show_main(app.handle());
            }
            tunnel::start_auto(app.handle());
            // Only installed (release) builds: a dev build must not repoint autostart at itself.
            #[cfg(all(windows, not(debug_assertions)))]
            migrate_autostart(app.handle());
            Ok(())
        })
        // Closing the window keeps the app (and its tunnels) running in the tray.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            sessions::list_sessions,
            sessions::save_session,
            sessions::delete_session,
            sessions::list_folders,
            sessions::create_folder,
            sessions::move_folder,
            sessions::delete_folder,
            sessions::move_session,
            terminal::open_local,
            terminal::term_write,
            terminal::term_write_bytes,
            terminal::term_resize,
            terminal::term_close,
            terminal::term_log_start,
            terminal::term_log_stop,
            terminal::list_shells,
            ssh::ssh_agent_status,
            ssh::hostkey::hostkey_answer,
            ssh::hostkey::known_hosts_list,
            ssh::hostkey::known_hosts_remove,
            importer::scan_ssh_config,
            importer::scan_putty,
            importer::scan_mobaxterm,
            importer::import_sessions,
            importer::export_config,
            importer::import_config,
            ssh::open_ssh,
            ssh::ssh_cwd,
            local_fs::local_list,
            local_fs::local_mkdir,
            local_fs::local_remove,
            local_fs::local_rename,
            sftp::sftp_list,
            sftp::sftp_transfer,
            sftp::sftp_transfer_cancel,
            sftp::sftp_chmod,
            sftp::sftp_mkdir,
            sftp::sftp_remove,
            sftp::sftp_rename,
            sftp::sftp_read_text,
            sftp::sftp_write_text,
            sftp::sftp_open_external,
            sftp::sftp_read_base64,
            sftp::sftp_tree,
            local_fs::local_tree,
            local_fs::local_read_base64,
            local_fs::local_save_base64,
            tunnel::list_tunnels,
            tunnel::save_tunnel,
            tunnel::delete_tunnel,
            tunnel::start_tunnel,
            tunnel::stop_tunnel,
            tunnel::start_all_tunnels,
            tunnel::stop_all_tunnels,
            tunnel::tunnel_statuses,
            tunnel::tunnel_stats,
            update::update_check,
            ssh::sftp_copy_remote,
            local_fs::local_copy,
            local_fs::local_read_text,
            local_fs::open_url,
            desktop::rdp::open_rdp,
            desktop::rdp::open_vnc,
            remote_term::serial_ports,
            ssh::ssh_side_exec,
            ssh::keys::ssh_keys_list,
            ssh::keys::ssh_key_generate,
            ssh::keys::ssh_key_install,
            macros::macros_load,
            macros::macros_save,
            macros::macro_shell_open,
            macros::macro_shell_run,
            macros::macro_shell_close,
            redis::redis_open,
            redis::redis_close,
            redis::redis_cmd,
            redis::redis_split,
            db::db_load,
            db::db_save,
            db::db_open,
            db::db_close,
            db::db_test,
            db::db_query,
            db::db_databases,
            db::db_tables,
            db::db_columns,
            db::db_ddl,
            db::db_routines,
            db::db_schemas,
            db::db_routine_ddl,
            websocket::ws_connect,
            websocket::ws_send,
            websocket::ws_close,
            config::applock::app_lock_get,
            config::applock::app_lock_set,
            desktop::nettools::net_run,
            desktop::nettools::net_stop,
            desktop::nettools::net_ports,
            desktop::nettools::net_resolve,
            local_fs::local_write_text,
            desktop::drag_out::drag_temp_dir,
            desktop::drag_out::start_file_drag,
            local_fs::clipboard_files,
            local_fs::clipboard_set_files,
            update::update_install,
            http::http_send,
            http::http_cancel,
            http::http_cookies,
            http::http_cookie_delete,
            http::http_save_body,
            http::api_load_workspaces,
            http::api_save_workspaces,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
