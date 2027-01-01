/// How this computer's copy of a book compares with the one iCloud Drive knows about.
#[derive(serde::Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum CloudState {
    /// Not in iCloud Drive, or not a Mac.
    Local,
    /// The newest version iCloud has told this Mac about.
    Current,
    /// An older version. A newer one is known and has not been downloaded.
    Older,
    /// Nothing on this Mac yet. Reading the file would wait for the download.
    Absent,
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct CloudCopy {
    state: CloudState,
    /// iCloud is holding another version that clashes with this one.
    conflict: bool,
}

const LOCAL: CloudCopy = CloudCopy { state: CloudState::Local, conflict: false };

/// Asks the system, never the network, so it answers offline too. It can only know about a newer version once
/// iCloud has told this Mac that there is one.
#[tauri::command]
pub async fn cloud_copy(path: String) -> Result<CloudCopy, String> {
    off_the_main_thread(move || cloud_copy_of(&path)).await
}

/// Asks iCloud to download the newest version. Returns at once; `cloud_copy` says when it has arrived.
#[tauri::command]
pub async fn fetch_cloud_copy(path: String) -> Result<(), String> {
    off_the_main_thread(move || fetch(&path)).await
}

/// The sync service can be slow to answer, and a command on the main thread would freeze every window.
async fn off_the_main_thread<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(task).await.map_err(|err| err.to_string())?
}

#[cfg(target_os = "macos")]
fn cloud_copy_of(path: &str) -> Result<CloudCopy, String> {
    use objc2_foundation::{
        NSArray, NSNumber, NSString, NSURL, NSURLIsUbiquitousItemKey, NSURLUbiquitousItemDownloadingStatusKey,
        NSURLUbiquitousItemHasUnresolvedConflictsKey,
    };

    let (in_cloud, status, conflicts) = unsafe {
        (
            NSURLIsUbiquitousItemKey,
            NSURLUbiquitousItemDownloadingStatusKey,
            NSURLUbiquitousItemHasUnresolvedConflictsKey,
        )
    };
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    let values = url
        .resourceValuesForKeys_error(&NSArray::from_slice(&[in_cloud, status, conflicts]))
        .map_err(|err| err.localizedDescription().to_string())?;
    let flag = |key| {
        values
            .objectForKey(key)
            .and_then(|value| value.downcast::<NSNumber>().ok())
            .is_some_and(|value| value.boolValue())
    };
    if !flag(in_cloud) {
        return Ok(LOCAL);
    }
    let status = values.objectForKey(status).and_then(|value| value.downcast::<NSString>().ok());
    Ok(CloudCopy { state: state_for(status.as_deref()), conflict: flag(conflicts) })
}

#[cfg(target_os = "macos")]
fn state_for(status: Option<&objc2_foundation::NSString>) -> CloudState {
    use objc2_foundation::{
        NSURLUbiquitousItemDownloadingStatusDownloaded, NSURLUbiquitousItemDownloadingStatusNotDownloaded,
    };

    // Apple's names mislead here: "Downloaded" is a local copy that is out of date, and "Current" is the newest.
    match status {
        Some(status) if status == unsafe { NSURLUbiquitousItemDownloadingStatusNotDownloaded } => CloudState::Absent,
        Some(status) if status == unsafe { NSURLUbiquitousItemDownloadingStatusDownloaded } => CloudState::Older,
        _ => CloudState::Current,
    }
}

#[cfg(target_os = "macos")]
fn fetch(path: &str) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    NSFileManager::defaultManager()
        .startDownloadingUbiquitousItemAtURL_error(&url)
        .map_err(|err| err.localizedDescription().to_string())
}

#[cfg(not(target_os = "macos"))]
fn cloud_copy_of(_path: &str) -> Result<CloudCopy, String> {
    Ok(LOCAL)
}

#[cfg(not(target_os = "macos"))]
fn fetch(_path: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{LOCAL, cloud_copy_of};

    #[test]
    fn a_book_outside_icloud_is_local() {
        let path = std::env::temp_dir().join(format!("manuscriptic-cloud-{}.manuscriptic", std::process::id()));
        std::fs::write(&path, "book").unwrap();
        let found = cloud_copy_of(&path.to_string_lossy());
        std::fs::remove_file(&path).unwrap();
        assert_eq!(found, Ok(LOCAL));
    }

    #[test]
    fn the_window_reads_the_state_by_its_lowercase_name() {
        let text = serde_json::to_string(&super::CloudCopy { state: super::CloudState::Older, conflict: true }).unwrap();
        assert_eq!(text, r#"{"state":"older","conflict":true}"#);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn each_download_status_says_whether_this_copy_is_the_newest() {
        use super::{CloudState, state_for};
        use objc2_foundation::{
            NSURLUbiquitousItemDownloadingStatusCurrent, NSURLUbiquitousItemDownloadingStatusDownloaded,
            NSURLUbiquitousItemDownloadingStatusNotDownloaded,
        };
        unsafe {
            assert_eq!(state_for(Some(NSURLUbiquitousItemDownloadingStatusCurrent)), CloudState::Current);
            assert_eq!(state_for(Some(NSURLUbiquitousItemDownloadingStatusDownloaded)), CloudState::Older);
            assert_eq!(state_for(Some(NSURLUbiquitousItemDownloadingStatusNotDownloaded)), CloudState::Absent);
        }
        assert_eq!(state_for(None), CloudState::Current);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_missing_book_looks_local_so_local_never_means_a_download_arrived() {
        let path = std::env::temp_dir().join("manuscriptic-cloud-missing.manuscriptic");
        assert_eq!(cloud_copy_of(&path.to_string_lossy()), Ok(LOCAL));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn asking_to_download_a_book_outside_icloud_is_an_error_not_a_hang() {
        let path = std::env::temp_dir().join("manuscriptic-cloud-nowhere.manuscriptic");
        assert!(super::fetch(&path.to_string_lossy()).is_err());
    }
}
