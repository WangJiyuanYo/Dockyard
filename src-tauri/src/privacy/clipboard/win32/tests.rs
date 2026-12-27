use super::*;
use std::os::windows::process::CommandExt;
use std::{env, io, process::Command, ptr::null, time::Duration};
use windows_sys::Win32::{
    Foundation::{GENERIC_ALL, HANDLE},
    System::{
        DataExchange::CountClipboardFormats,
        StationsAndDesktops::{
            CreateDesktopW, CreateWindowStationW, GetProcessWindowStation, GetThreadDesktop,
            GetUserObjectInformationW, SetProcessWindowStation, SetThreadDesktop, UOI_FLAGS,
            UOI_NAME, USEROBJECTFLAGS,
        },
        Threading::{GetCurrentThreadId, CREATE_NO_WINDOW},
    },
    UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, PeekMessageW, CWF_CREATE_ONLY, HWND_MESSAGE, MSG,
        PM_NOREMOVE, WSF_VISIBLE,
    },
};

#[test]
fn marker_size_and_lock_failures_are_distinct_from_changed_data() {
    let marker = Marker {
        owner: 12,
        format: 42,
        token: [7; 16],
    };
    let size = marker.token.len();
    assert!(matches!(
        marker_data_status(&marker, 0, || panic!("unknown size")),
        MarkerStatus::Unavailable
    ));
    assert!(matches!(
        marker_data_status(&marker, size - 1, || panic!("short buffer")),
        MarkerStatus::Changed
    ));
    assert!(matches!(
        marker_data_status(&marker, size, || None),
        MarkerStatus::Unavailable
    ));
    assert!(matches!(
        marker_data_status(&marker, size, || Some([9; 16])),
        MarkerStatus::Changed
    ));
    assert!(matches!(
        marker_data_status(&marker, size, || Some(marker.token)),
        MarkerStatus::Original
    ));
}

#[track_caller]
fn check_win32(success: bool) {
    assert!(success, "{}", io::Error::last_os_error());
}

fn station_name(station: HANDLE) -> String {
    let mut name = [0u16; 256];
    check_win32(unsafe {
        GetUserObjectInformationW(
            station,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            size_of_val(&name) as u32,
            null_mut(),
        ) != 0
    });
    let end = name.iter().position(|&unit| unit == 0).unwrap();
    assert!(end > 0);
    String::from_utf16(&name[..end]).unwrap()
}

fn isolated_owner() -> HWND {
    unsafe {
        let original = GetProcessWindowStation();
        check_win32(!original.is_null());
        let original_name = station_name(original);
        let requested = format!("Dockyard-{}", uuid::Uuid::new_v4());
        let wide: Vec<_> = requested.encode_utf16().chain([0]).collect();
        let mut station = CreateWindowStationW(wide.as_ptr(), CWF_CREATE_ONLY, GENERIC_ALL, null());
        if station.is_null() {
            station = CreateWindowStationW(null(), CWF_CREATE_ONLY, GENERIC_ALL, null());
        }
        check_win32(!station.is_null());
        let name = station_name(station);
        assert!(!name.eq_ignore_ascii_case("WinSta0"));
        assert!(!name.eq_ignore_ascii_case(&original_name));
        check_win32(SetProcessWindowStation(station) != 0);

        let active = GetProcessWindowStation();
        check_win32(!active.is_null());
        assert_ne!(active, original);
        assert_eq!(station_name(active), name);
        let mut flags = USEROBJECTFLAGS::default();
        check_win32(
            GetUserObjectInformationW(
                active,
                UOI_FLAGS,
                (&raw mut flags).cast(),
                size_of_val(&flags) as u32,
                null_mut(),
            ) != 0,
        );
        assert_eq!(flags.dwFlags & WSF_VISIBLE as u32, 0);

        let desktop = CreateDesktopW(w!("Default"), null(), null(), 0, GENERIC_ALL, null());
        check_win32(!desktop.is_null());
        check_win32(SetThreadDesktop(desktop) != 0);
        let owner = CreateWindowExW(
            0,
            w!("STATIC"),
            null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            null_mut(),
            null_mut(),
            null(),
        );
        check_win32(!owner.is_null());
        assert_eq!(GetThreadDesktop(GetCurrentThreadId()), desktop);
        assert_eq!(GetProcessWindowStation(), active);
        owner
    }
}

fn read(format: u32, size: usize) -> Vec<u8> {
    unsafe {
        let data = GetClipboardData(format);
        check_win32(!data.is_null());
        assert!(GlobalSize(data) >= size);
        let pointer = GlobalLock(data).cast::<u8>();
        check_win32(!pointer.is_null());
        let bytes = std::slice::from_raw_parts(pointer, size).to_vec();
        GlobalUnlock(data);
        bytes
    }
}

fn unicode(text: &str) -> Vec<u8> {
    text.encode_utf16()
        .chain([0])
        .flat_map(u16::to_le_bytes)
        .collect()
}

fn wait_for_cleanup(start: Instant) {
    loop {
        unsafe {
            PeekMessageW(&mut MSG::default(), null_mut(), 0, 0, PM_NOREMOVE);
        }
        if STATE
            .try_lock()
            .is_ok_and(|state| !state.running && state.pending.is_none())
        {
            assert!(start.elapsed() >= Duration::from_secs(30));
            return;
        }
        assert!(
            start.elapsed() < Duration::from_secs(35),
            "cleanup timed out"
        );
        thread::sleep(Duration::from_millis(25));
    }
}

#[test]
#[ignore = "requires a private Windows station and two real 30-second clipboard timeouts"]
fn isolated_clipboard() {
    const CHILD: &str = "DOCKYARD_CLIPBOARD_TEST_CHILD";
    const TEST: &str = "privacy::clipboard::win32::tests::isolated_clipboard";
    const DONE: &str = "isolated clipboard verified";
    let args = ["--ignored", "--exact", TEST, "--nocapture"];
    if env::var_os(CHILD).is_none() {
        let output = Command::new(env::current_exe().unwrap())
            .args(args)
            .env(CHILD, "1")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .unwrap();
        assert!(
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains(DONE),
            "{output:?}"
        );
        return;
    }
    assert!(env::args().skip(1).eq(args));
    let owner = isolated_owner();
    let text = "私密空间🔐 e\u{301}\r\n第二行";
    let expected = unicode(text);
    let start = Instant::now();
    copy(owner, text).unwrap();
    {
        let _clipboard = Clipboard::reopen().unwrap();
        assert_eq!(unsafe { GetClipboardOwner() }, owner);
        assert_eq!(read(CF_UNICODETEXT.into(), expected.len()), expected);
        let marker = register(w!("ExcludeClipboardContentFromMonitorProcessing")).unwrap();
        assert_ne!(read(marker, 16), [0; 16]);
        for format in [
            w!("CanIncludeInClipboardHistory"),
            w!("CanUploadToCloudClipboard"),
        ] {
            assert_eq!(read(register(format).unwrap(), 4), [0; 4]);
        }
    }
    wait_for_cleanup(start);
    unsafe {
        SetLastError(ERROR_SUCCESS);
        assert_eq!(CountClipboardFormats(), 0);
        assert_eq!(GetLastError(), ERROR_SUCCESS);
    }

    let start = Instant::now();
    copy(owner, text).unwrap();
    let replacement = unicode("替换内容📋");
    {
        let mut clipboard = Clipboard::open(owner).unwrap();
        assert!(clipboard.empty());
        assert!(clipboard.put((CF_UNICODETEXT.into(), Buffer::bytes(&replacement).unwrap())));
    }
    let sequence = unsafe { GetClipboardSequenceNumber() };
    assert_ne!(sequence, 0);
    wait_for_cleanup(start);
    {
        let clipboard = Clipboard::reopen().unwrap();
        assert_eq!(clipboard.sequence(), sequence);
        assert_eq!(read(CF_UNICODETEXT.into(), replacement.len()), replacement);
    }
    check_win32(unsafe { DestroyWindow(owner) } != 0);
    println!("{DONE}");
}
