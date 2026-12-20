#[derive(serde::Serialize)]
pub struct ClipboardContents {
    pub html: Option<String>,
    pub text: Option<String>,
}

/// What the clipboard holds, for the editor's right-click Paste items, on
/// platforms where the web view will not let a page read it (macOS). None
/// means the web view can read it, so the editor should ask that instead.
#[tauri::command]
pub fn clipboard_contents() -> Option<ClipboardContents> {
    read_clipboard()
}

#[cfg(target_os = "macos")]
fn read_clipboard() -> Option<ClipboardContents> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardType, NSPasteboardTypeHTML, NSPasteboardTypeString};

    let board = NSPasteboard::generalPasteboard();
    let read = |kind: &NSPasteboardType| board.stringForType(kind).map(|value| value.to_string());
    Some(ClipboardContents {
        html: read(unsafe { NSPasteboardTypeHTML }),
        text: read(unsafe { NSPasteboardTypeString }),
    })
}

#[cfg(not(target_os = "macos"))]
fn read_clipboard() -> Option<ClipboardContents> {
    None
}
