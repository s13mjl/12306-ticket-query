#![windows_subsystem = "windows"]

use serde::Deserialize;
use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::mem::{size_of, zeroed};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, HWND, LPARAM, LRESULT, POINT, WPARAM,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::Shell::{
    ShellExecuteW, Shell_NotifyIconW, NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO,
    NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
    DispatchMessageW, GetCursorPos, GetMessageW, LoadCursorW, LoadIconW, LoadImageW, MessageBoxW,
    PostMessageW, PostQuitMessage, RegisterClassW, SetForegroundWindow, TrackPopupMenu,
    TranslateMessage, IDI_APPLICATION, IMAGE_ICON, LR_LOADFROMFILE, MB_ICONINFORMATION,
    MB_ICONWARNING, MB_OK, MF_SEPARATOR, MF_STRING, MSG, SW_SHOWNORMAL, TPM_BOTTOMALIGN,
    TPM_NONOTIFY, TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_CLOSE, WM_CONTEXTMENU,
    WM_DESTROY, WM_LBUTTONDBLCLK, WM_NULL, WM_RBUTTONUP, WNDCLASSW,
};

const CREATE_NO_WINDOW: u32 = 0x08000000;
const SERVER_BUNDLE: &[u8] = include_bytes!("../../build-output/server.cjs");
const ICON_BYTES: &[u8] = include_bytes!("../assets/app.ico");
const TRAY_ID: u32 = 1;
const WM_TRAY: u32 = WM_APP + 1;
const WM_TRAY_NOTIFY: u32 = WM_APP + 2;
const IDC_ARROW: *const u16 = 32512 as *const u16;

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

struct Shared {
    data_dir: PathBuf,
    url: Mutex<Option<String>>,
    port: Mutex<Option<u16>>,
    token: Mutex<Option<String>>,
    notifications: Mutex<Vec<(String, String)>>,
    hwnd: Mutex<isize>,
}

static SHARED: OnceLock<Arc<Shared>> = OnceLock::new();

fn shared() -> &'static Arc<Shared> {
    SHARED.get().expect("shared state not initialized")
}

fn wide(text: &str) -> Vec<u16> {
    OsStr::new(text)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn write_wide(dest: &mut [u16], text: &str, max_units: usize) {
    let units: Vec<u16> = text.encode_utf16().collect();
    let limit = max_units.saturating_sub(1).min(dest.len().saturating_sub(1));
    let count = units.len().min(limit);
    dest[..count].copy_from_slice(&units[..count]);
    if dest.len() > count {
        dest[count] = 0;
    }
}

#[derive(Deserialize, Debug, Clone)]
struct RuntimeInfo {
    url: Option<String>,
    port: Option<u16>,
    token: Option<String>,
}

#[derive(Deserialize)]
struct ReadyMsg {
    url: String,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    token: Option<String>,
}

#[derive(Deserialize)]
struct NotifyMsg {
    title: String,
    body: String,
}

fn resolve_data_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("APP_DATA_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let appdata = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    appdata.join("12306-gui")
}

fn read_runtime(data_dir: &Path) -> Option<RuntimeInfo> {
    let text = fs::read_to_string(data_dir.join("runtime.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn check_node_version(node: &Path) -> Option<u32> {
    let output = Command::new(node)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let trimmed = text.trim().trim_start_matches('v');
    let major = trimmed.split('.').next()?.parse::<u32>().ok()?;
    Some(major)
}

fn find_node() -> Option<PathBuf> {
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("node.exe");
            if candidate.is_file() {
                if let Some(major) = check_node_version(&candidate) {
                    if major >= 20 {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(&pf).join("nodejs").join("node.exe"));
    }
    if let Some(pf86) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(&pf86).join("nodejs").join("node.exe"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(&local)
                .join("Programs")
                .join("nodejs")
                .join("node.exe"),
        );
    }
    if let Some(nvm) = std::env::var_os("NVM_SYMLINK") {
        candidates.push(PathBuf::from(&nvm).join("node.exe"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        candidates.push(
            PathBuf::from(&appdata)
                .join("nvm")
                .join("current")
                .join("node.exe"),
        );
    }
    for candidate in candidates {
        if candidate.is_file() {
            if let Some(major) = check_node_version(&candidate) {
                if major >= 20 {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn open_in_browser(url: &str) {
    unsafe {
        let op = wide("open");
        let target = wide(url);
        ShellExecuteW(
            ptr::null_mut(),
            op.as_ptr(),
            target.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        );
    }
}

fn show_message(text: &str, caption: &str, flags: u32) {
    unsafe {
        let t = wide(text);
        let c = wide(caption);
        MessageBoxW(ptr::null_mut(), t.as_ptr(), c.as_ptr(), flags);
    }
}

fn show_missing_node_dialog() {
    show_message(
        "未检测到 Node.js 20 或更高版本。\n\n12306 查票需要本机安装 Node.js 20+ 才能运行本地服务。\n点击“确定”后将打开 Node.js 官网下载页，安装完成后请重新运行本程序。",
        "12306 查票 - 缺少 Node.js",
        MB_OK | MB_ICONWARNING,
    );
    open_in_browser("https://nodejs.org/zh-cn/download");
}

fn ensure_server_bundle(data_dir: &Path) -> Result<PathBuf, String> {
    let app_dir = data_dir.join("app");
    fs::create_dir_all(&app_dir).map_err(|e| format!("创建运行目录失败：{e}"))?;
    let path = app_dir.join("server.cjs");
    let same = fs::read(&path)
        .map(|existing| existing == SERVER_BUNDLE)
        .unwrap_or(false);
    if !same {
        fs::write(&path, SERVER_BUNDLE).map_err(|e| format!("写入服务端文件失败：{e}"))?;
    }
    Ok(path)
}

fn ensure_icon(data_dir: &Path) -> Option<PathBuf> {
    let icon_path = data_dir.join("app.ico");
    let same = fs::read(&icon_path)
        .map(|existing| existing == ICON_BYTES)
        .unwrap_or(false);
    if !same {
        fs::write(&icon_path, ICON_BYTES).ok()?;
    }
    Some(icon_path)
}

unsafe fn fill_notify_icon(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut nid: NOTIFYICONDATAW = zeroed();
    nid.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = TRAY_ID;
    nid
}

unsafe fn add_tray_icon(hwnd: HWND, icon_path: Option<&Path>) {
    let icon = if let Some(path) = icon_path {
        let wpath = wide(&path.to_string_lossy());
        let loaded = LoadImageW(
            ptr::null_mut(),
            wpath.as_ptr(),
            IMAGE_ICON,
            32,
            32,
            LR_LOADFROMFILE,
        );
        if loaded.is_null() {
            LoadIconW(ptr::null_mut(), IDI_APPLICATION)
        } else {
            loaded as _
        }
    } else {
        LoadIconW(ptr::null_mut(), IDI_APPLICATION)
    };
    let mut nid = fill_notify_icon(hwnd);
    nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP;
    nid.uCallbackMessage = WM_TRAY;
    nid.hIcon = icon;
    write_wide(&mut nid.szTip, "12306 查票（本地服务）", 128);
    Shell_NotifyIconW(NIM_ADD, &nid);
}

unsafe fn remove_tray_icon(hwnd: HWND) {
    let nid = fill_notify_icon(hwnd);
    Shell_NotifyIconW(NIM_DELETE, &nid);
}

unsafe fn show_balloon(hwnd: HWND, title: &str, body: &str) {
    let mut nid = fill_notify_icon(hwnd);
    nid.uFlags = NIF_INFO;
    write_wide(&mut nid.szInfoTitle, title, 64);
    write_wide(&mut nid.szInfo, body, 256);
    nid.dwInfoFlags = NIIF_INFO;
    Shell_NotifyIconW(NIM_MODIFY, &nid);
}

fn send_shutdown() {
    let data_dir = shared().data_dir.clone();
    let runtime = read_runtime(&data_dir);
    let port = shared()
        .port
        .lock()
        .ok()
        .and_then(|v| *v)
        .or_else(|| runtime.as_ref().and_then(|r| r.port));
    let token = shared()
        .token
        .lock()
        .ok()
        .and_then(|v| v.clone())
        .or_else(|| runtime.as_ref().and_then(|r| r.token.clone()));
    let (Some(port), Some(token)) = (port, token) else {
        return;
    };
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let req = format!(
        "POST /api/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-App-Token: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        port, token
    );
    let _ = stream.write_all(req.as_bytes());
    let _ = stream.flush();
    let mut buf = [0u8; 256];
    let _ = stream.read(&mut buf);
}

fn open_current_url() {
    let url = shared()
        .url
        .lock()
        .ok()
        .and_then(|v| v.clone())
        .or_else(|| read_runtime(&shared().data_dir).and_then(|r| r.url));
    match url {
        Some(url) => open_in_browser(&url),
        None => show_message(
            "本地服务正在启动，请稍候再试；若长时间无响应，请退出后重新启动程序。",
            "12306 查票",
            MB_OK | MB_ICONINFORMATION,
        ),
    }
}

unsafe fn show_tray_menu(hwnd: HWND) {
    let menu = CreatePopupMenu();
    if menu.is_null() {
        return;
    }
    let open_label = wide("打开界面");
    let exit_label = wide("退出程序");
    AppendMenuW(menu, MF_STRING, 1, open_label.as_ptr());
    AppendMenuW(menu, MF_SEPARATOR, 0, ptr::null());
    AppendMenuW(menu, MF_STRING, 2, exit_label.as_ptr());
    let mut pt = POINT { x: 0, y: 0 };
    GetCursorPos(&mut pt);
    SetForegroundWindow(hwnd);
    let cmd = TrackPopupMenu(
        menu,
        TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY | TPM_BOTTOMALIGN,
        pt.x,
        pt.y,
        0,
        hwnd,
        ptr::null(),
    );
    DestroyMenu(menu);
    if cmd == 1 {
        open_current_url();
    } else if cmd == 2 {
        if !SHUTTING_DOWN.swap(true, Ordering::SeqCst) {
            send_shutdown();
            thread::sleep(Duration::from_millis(260));
        }
        PostQuitMessage(0);
    }
    PostMessageW(hwnd, WM_NULL, 0, 0);
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_TRAY => {
            let event = (lparam as u32) & 0xFFFF;
            if event == WM_RBUTTONUP || event == WM_CONTEXTMENU {
                show_tray_menu(hwnd);
            } else if event == WM_LBUTTONDBLCLK {
                open_current_url();
            }
            0
        }
        WM_TRAY_NOTIFY => {
            let payload = shared()
                .notifications
                .lock()
                .ok()
                .and_then(|mut queue| {
                    if queue.is_empty() {
                        None
                    } else {
                        Some(queue.remove(0))
                    }
                });
            if let Some((title, body)) = payload {
                show_balloon(hwnd, &title, &body);
            }
            0
        }
        WM_CLOSE => {
            if !SHUTTING_DOWN.swap(true, Ordering::SeqCst) {
                send_shutdown();
                thread::sleep(Duration::from_millis(260));
            }
            DestroyWindow(hwnd);
            0
        }
        m if m == WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn create_tray_window(icon_path: Option<&Path>) -> Option<HWND> {
    unsafe {
        let hinstance = GetModuleHandleW(ptr::null());
        let class_name = wide("Timer12306GuiTrayClass");
        let window_title = wide("12306 查票");
        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: ptr::null_mut(),
            hCursor: LoadCursorW(ptr::null_mut(), IDC_ARROW),
            hbrBackground: ptr::null_mut(),
            lpszMenuName: ptr::null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            window_title.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            hinstance,
            ptr::null(),
        );
        if hwnd.is_null() {
            return None;
        }
        add_tray_icon(hwnd, icon_path);
        Some(hwnd)
    }
}

fn spawn_server(node: &Path, bundle: &Path, data_dir: &Path) -> Result<Child, String> {
    Command::new(node)
        .arg(bundle)
        .env("APP_DATA_DIR", data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动本地服务失败：{e}"))
}

fn main() {
    let data_dir = resolve_data_dir();
    let _ = fs::create_dir_all(&data_dir);

    // 单实例互斥
    let mutex_name = wide("Local\\12306-gui-shell-single-instance");
    let mutex: HANDLE = unsafe { CreateMutexW(ptr::null(), 0, mutex_name.as_ptr()) };
    let already_exists = unsafe { GetLastError() == ERROR_ALREADY_EXISTS };
    if already_exists {
        let runtime = read_runtime(&data_dir);
        if let Some(url) = runtime.and_then(|r| r.url) {
            open_in_browser(&url);
        } else {
            // 等待已有实例写入 runtime.json
            let mut opened = false;
            for _ in 0..10 {
                thread::sleep(Duration::from_millis(200));
                if let Some(url) = read_runtime(&data_dir).and_then(|r| r.url) {
                    open_in_browser(&url);
                    opened = true;
                    break;
                }
            }
            if !opened {
                show_message(
                    "12306 查票已经在运行，请在系统托盘（桌面右下角）查看并打开界面。",
                    "12306 查票",
                    MB_OK | MB_ICONINFORMATION,
                );
            }
        }
        if !mutex.is_null() {
            unsafe { CloseHandle(mutex) };
        }
        return;
    }

    let Some(node) = find_node() else {
        show_missing_node_dialog();
        if !mutex.is_null() {
            unsafe { CloseHandle(mutex) };
        }
        return;
    };

    let bundle = match ensure_server_bundle(&data_dir) {
        Ok(path) => path,
        Err(error) => {
            show_message(&error, "12306 查票", MB_OK | MB_ICONWARNING);
            if !mutex.is_null() {
                unsafe { CloseHandle(mutex) };
            }
            return;
        }
    };
    let icon_path = ensure_icon(&data_dir);

    let shared_state = Arc::new(Shared {
        data_dir: data_dir.clone(),
        url: Mutex::new(None),
        port: Mutex::new(None),
        token: Mutex::new(None),
        notifications: Mutex::new(Vec::new()),
        hwnd: Mutex::new(0),
    });
    let _ = SHARED.set(shared_state);

    let Some(hwnd) = create_tray_window(icon_path.as_deref()) else {
        show_message(
            "创建系统托盘窗口失败，无法启动程序。",
            "12306 查票",
            MB_OK | MB_ICONWARNING,
        );
        if !mutex.is_null() {
            unsafe { CloseHandle(mutex) };
        }
        return;
    };
    if let Ok(mut h) = shared().hwnd.lock() {
        *h = hwnd as isize;
    }

    let mut child = match spawn_server(&node, &bundle, &data_dir) {
        Ok(child) => child,
        Err(error) => {
            show_message(&error, "12306 查票", MB_OK | MB_ICONWARNING);
            unsafe { remove_tray_icon(hwnd) };
            if !mutex.is_null() {
                unsafe { CloseHandle(mutex) };
            }
            return;
        }
    };

    // 读取 stdout：处理 READY / NOTIFY 标记
    if let Some(stdout) = child.stdout.take() {
        let hwnd_raw = hwnd as isize;
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(rest) = line.strip_prefix("@@READY@@") {
                    if let Ok(msg) = serde_json::from_str::<ReadyMsg>(rest) {
                        if let Ok(mut url) = shared().url.lock() {
                            *url = Some(msg.url.clone());
                        }
                        if let Ok(mut port) = shared().port.lock() {
                            *port = msg.port;
                        }
                        if let Ok(mut token) = shared().token.lock() {
                            *token = msg.token.clone();
                        }
                        open_in_browser(&msg.url);
                    }
                } else if let Some(rest) = line.strip_prefix("@@NOTIFY@@") {
                    if let Ok(msg) = serde_json::from_str::<NotifyMsg>(rest) {
                        if let Ok(mut queue) = shared().notifications.lock() {
                            queue.push((msg.title, msg.body));
                        }
                        let hwnd_ptr = hwnd_raw as HWND;
                        unsafe { PostMessageW(hwnd_ptr, WM_TRAY_NOTIFY, 0, 0) };
                    }
                }
            }
            if !SHUTTING_DOWN.load(Ordering::SeqCst) {
                if let Ok(mut queue) = shared().notifications.lock() {
                    queue.push((
                        "12306 查票".to_string(),
                        "本地服务已停止运行；可右键托盘图标退出程序后重新启动。".to_string(),
                    ));
                }
                let hwnd_ptr = hwnd_raw as HWND;
                unsafe { PostMessageW(hwnd_ptr, WM_TRAY_NOTIFY, 0, 0) };
            }
        });
    }

    // 保存服务端日志便于排查问题
    if let Some(stderr) = child.stderr.take() {
        let log_path = data_dir.join("server.log");
        thread::spawn(move || {
            let file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&log_path);
            let mut file = match file {
                Ok(f) => f,
                Err(_) => return,
            };
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                let _ = writeln!(file, "{}", line);
                let _ = file.flush();
            }
        });
    }

    // 主线程消息循环
    unsafe {
        let mut msg: MSG = zeroed();
        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }

    SHUTTING_DOWN.store(true, Ordering::SeqCst);
    let _ = child.kill();
    let _ = child.wait();
    unsafe {
        remove_tray_icon(hwnd);
        DestroyWindow(hwnd);
    }
    if !mutex.is_null() {
        unsafe { CloseHandle(mutex) };
    }
}
