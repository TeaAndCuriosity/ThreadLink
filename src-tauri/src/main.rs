#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    thread_link_lib::configure_portable_environment();
    thread_link_lib::run()
}
