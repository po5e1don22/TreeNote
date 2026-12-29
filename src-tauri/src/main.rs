// Предотвращает появление лишнего окна консоли в релизной сборке Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    treenote_lib::run();
}
