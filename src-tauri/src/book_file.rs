use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use zip::result::ZipError;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const HISTORY_FILE: &str = "history.json";

#[tauri::command]
pub fn file_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

/// When the book file last changed and how big it is. Cheap enough to ask every few seconds, so a window
/// can tell that another computer or a sync service has replaced the book under it.
#[derive(serde::Serialize, PartialEq, Debug)]
pub struct BookStamp {
    modified: i64,
    size: u64,
}

#[tauri::command]
pub fn book_stamp(path: String) -> Option<BookStamp> {
    stamp_of(Path::new(&path))
}

fn stamp_of(path: &Path) -> Option<BookStamp> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    Some(BookStamp { modified, size: meta.len() })
}

/// Off the main thread, because reading a book that is only in iCloud waits for it to download.
#[tauri::command(async)]
pub fn read_book(path: String) -> Result<BTreeMap<String, String>, String> {
    let file = File::open(&path).map_err(|err| err.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|err| err.to_string())?;
    let mut files = BTreeMap::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|err| err.to_string())?;
        let name = entry.name().to_string();
        if name == HISTORY_FILE {
            continue;
        }
        // Zip tools add folder entries such as "scenes/"; their trailing slash is not an unsafe empty part.
        let checked = if entry.is_dir() { name.trim_end_matches('/') } else { name.as_str() };
        if !safe_entry(checked) {
            return Err(format!("The book contains an unsafe path: {name}"));
        }
        if entry.is_dir() {
            continue;
        }
        let mut text = String::new();
        entry.read_to_string(&mut text).map_err(|err| err.to_string())?;
        files.insert(name, text);
    }
    if !files.contains_key("binder.json") {
        return Err("That file is not a Manuscriptic book.".to_string());
    }
    Ok(files)
}

#[tauri::command(async)]
pub fn read_history(path: String) -> Result<Option<String>, String> {
    let file = File::open(&path).map_err(|err| err.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|err| err.to_string())?;
    let mut entry = match archive.by_name(HISTORY_FILE) {
        Ok(entry) => entry,
        Err(ZipError::FileNotFound) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    let mut text = String::new();
    entry.read_to_string(&mut text).map_err(|err| err.to_string())?;
    Ok(Some(text))
}

#[tauri::command]
pub fn write_export(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
    }
    fs::write(target, bytes).map_err(|err| err.to_string())
}

#[tauri::command]
pub fn write_book(
    path: String,
    files: BTreeMap<String, String>,
    keep: Vec<String>,
    overwrite: bool,
) -> Result<(), String> {
    for name in files.keys().chain(keep.iter()) {
        if !safe_entry(name) {
            return Err(format!("Refusing to write an unsafe path: {name}"));
        }
    }
    if !files.contains_key("binder.json") && !keep.iter().any(|name| name == "binder.json") {
        return Err("A book needs a binder.".to_string());
    }
    let target = PathBuf::from(&path);
    if target.exists() && !overwrite {
        return Err("already-exists".to_string());
    }
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
    }
    if !target.exists() && !keep.is_empty() {
        return Err("That book is not on disk.".to_string());
    }
    if keep.is_empty() {
        return write_fresh(&target, &files);
    }
    write_patch(&target, &files, &keep)
}

fn write_fresh(target: &Path, files: &BTreeMap<String, String>) -> Result<(), String> {
    write_atomically(target, |writer| write_texts(writer, files))
}

fn write_patch(target: &Path, files: &BTreeMap<String, String>, keep: &[String]) -> Result<(), String> {
    let source = File::open(target).map_err(|err| err.to_string())?;
    let mut archive = ZipArchive::new(source).map_err(|err| err.to_string())?;
    let keep_names: BTreeSet<&str> = keep.iter().map(String::as_str).collect();
    write_atomically(target, |writer| {
        let mut copied = BTreeSet::new();
        for index in 0..archive.len() {
            let entry = archive.by_index(index).map_err(|err| err.to_string())?;
            let name = entry.name().to_string();
            if files.contains_key(&name) || !keep_names.contains(name.as_str()) {
                continue;
            }
            if !copied.insert(name.clone()) {
                continue;
            }
            writer.raw_copy_file(entry).map_err(|err| err.to_string())?;
        }
        for name in &keep_names {
            if !copied.contains(*name) && !files.contains_key(*name) {
                return Err(format!("The book on disk is missing {name}. This window did not save."));
            }
        }
        write_texts(writer, files)
    })
}

fn write_texts(writer: &mut ZipWriter<File>, files: &BTreeMap<String, String>) -> Result<(), String> {
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, text) in files {
        writer.start_file(name, options).map_err(|err| err.to_string())?;
        writer.write_all(text.as_bytes()).map_err(|err| err.to_string())?;
    }
    Ok(())
}

fn write_atomically(target: &Path, build: impl FnOnce(&mut ZipWriter<File>) -> Result<(), String>) -> Result<(), String> {
    let temporary = temp_path(target);
    let written = (|| {
        let file = File::create(&temporary).map_err(|err| err.to_string())?;
        let mut writer = ZipWriter::new(file);
        build(&mut writer)?;
        let written = writer.finish().map_err(|err| err.to_string())?;
        written.sync_all().map_err(|err| err.to_string())?;
        fs::rename(&temporary, target).map_err(|err| err.to_string())
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

fn safe_entry(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.split(['/', '\\']).any(|part| part.is_empty() || part == ".." || part == ".")
}

fn temp_path(target: &Path) -> PathBuf {
    let mut temporary = target.as_os_str().to_owned();
    temporary.push(".tmp");
    PathBuf::from(temporary)
}

#[cfg(test)]
mod tests {
    use super::{file_exists, read_book, read_history, write_book, write_export};
    use std::fs::{self, File};
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipArchive, ZipWriter};

    fn book_dir() -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("manuscriptic-zip-{}-{id}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn an_export_keeps_the_extension_it_was_given() {
        let dir = book_dir();
        let pdf = dir.join("Bone Eaters.pdf");
        write_export(pdf.to_string_lossy().to_string(), b"%PDF".to_vec()).unwrap();
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF");
        assert!(!dir.join("Bone Eaters.docx").exists());
        let docx = dir.join("Bone Eaters.docx");
        write_export(docx.to_string_lossy().to_string(), b"PK".to_vec()).unwrap();
        assert_eq!(fs::read(&docx).unwrap(), b"PK");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_exists_only_when_the_path_is_a_file() {
        let dir = book_dir();
        let missing = dir.join("missing.manuscriptic");
        assert!(!file_exists(missing.to_string_lossy().to_string()));
        let present = dir.join("Castus.manuscriptic");
        fs::write(&present, b"x").unwrap();
        assert!(file_exists(present.to_string_lossy().to_string()));
        assert!(!file_exists(dir.to_string_lossy().to_string()));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_book_zip_round_trips_the_binder_and_a_scene() {
        let dir = book_dir();
        let path = dir.join("Castus.manuscriptic");
        let mut files = std::collections::BTreeMap::new();
        files.insert("binder.json".to_string(), "{\"title\":\"Castus\"}\n".to_string());
        files.insert(
            "scenes/opening.prose".to_string(),
            "p The [[b]]long[[/b]] road\n".to_string(),
        );
        write_book(path.to_string_lossy().to_string(), files.clone(), Vec::new(), false).unwrap();
        let refused = write_book(path.to_string_lossy().to_string(), files.clone(), Vec::new(), false);
        assert_eq!(refused.unwrap_err(), "already-exists");
        let read = read_book(path.to_string_lossy().to_string()).unwrap();
        assert_eq!(read.get("scenes/opening.prose").unwrap(), "p The [[b]]long[[/b]] road\n");
        assert_eq!(read_history(path.to_string_lossy().to_string()).unwrap(), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_save_copies_unchanged_entries_and_replaces_the_scene() {
        let dir = book_dir();
        let path = dir.join("Castus.manuscriptic");
        let mut stored = ZipWriter::new(File::create(&path).unwrap());
        let plain = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        stored.start_file("binder.json", plain).unwrap();
        stored.write_all(b"{\"title\":\"Castus\"}\n").unwrap();
        stored.start_file("scenes/opening.prose", plain).unwrap();
        stored.write_all(b"p One\n").unwrap();
        stored.start_file("history.json", plain).unwrap();
        stored.write_all(b"{\"checkpoint\":{},\"snapshots\":[]}\n").unwrap();
        stored.finish().unwrap();

        let mut changed = std::collections::BTreeMap::new();
        changed.insert("binder.json".to_string(), "{\"title\":\"Castus\"}\n".to_string());
        changed.insert("scenes/opening.prose".to_string(), "p Two\n".to_string());
        write_book(
            path.to_string_lossy().to_string(),
            changed,
            vec!["history.json".to_string()],
            true,
        )
        .unwrap();

        let read = read_book(path.to_string_lossy().to_string()).unwrap();
        assert_eq!(read.get("scenes/opening.prose").unwrap(), "p Two\n");
        assert_eq!(
            read_history(path.to_string_lossy().to_string()).unwrap().as_deref(),
            Some("{\"checkpoint\":{},\"snapshots\":[]}\n")
        );
        let archive_file = File::open(&path).unwrap();
        let mut archive = ZipArchive::new(archive_file).unwrap();
        let history = archive.by_name("history.json").unwrap();
        assert_eq!(history.compression(), CompressionMethod::Stored);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_stamp_changes_when_the_book_is_replaced() {
        let dir = book_dir();
        let path = dir.join("Castus.manuscriptic");
        assert_eq!(super::stamp_of(&path), None);
        fs::write(&path, "one").unwrap();
        let first = super::stamp_of(&path).unwrap();
        fs::write(&path, "a longer book").unwrap();
        assert_ne!(super::stamp_of(&path).unwrap(), first);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_book_with_folder_entries_still_opens() {
        let dir = book_dir();
        let path = dir.join("Castus.manuscriptic");
        let mut stored = ZipWriter::new(File::create(&path).unwrap());
        let plain = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        stored.start_file("binder.json", plain).unwrap();
        stored.write_all(b"{\"title\":\"Castus\"}\n").unwrap();
        stored.add_directory("scenes/", plain).unwrap();
        stored.start_file("scenes/opening.prose", plain).unwrap();
        stored.write_all(b"p One\n").unwrap();
        stored.finish().unwrap();

        let read = read_book(path.to_string_lossy().to_string()).unwrap();
        assert_eq!(read.get("scenes/opening.prose").unwrap(), "p One\n");
        assert!(!read.contains_key("scenes/"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unsafe_folder_entry_is_still_refused() {
        let dir = book_dir();
        let path = dir.join("Castus.manuscriptic");
        let mut stored = ZipWriter::new(File::create(&path).unwrap());
        let plain = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        stored.start_file("binder.json", plain).unwrap();
        stored.write_all(b"{\"title\":\"Castus\"}\n").unwrap();
        stored.add_directory("scenes/../", plain).unwrap();
        stored.finish().unwrap();

        let refused = read_book(path.to_string_lossy().to_string());
        assert!(refused.unwrap_err().contains("unsafe path"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_missing_kept_entry_leaves_the_book_alone() {
        let dir = book_dir();
        let path = dir.join("Castus.manuscriptic");
        let mut files = std::collections::BTreeMap::new();
        files.insert("binder.json".to_string(), "{\"title\":\"Castus\"}\n".to_string());
        files.insert("scenes/opening.prose".to_string(), "p One\n".to_string());
        write_book(path.to_string_lossy().to_string(), files, Vec::new(), false).unwrap();
        let mut changed = std::collections::BTreeMap::new();
        changed.insert("binder.json".to_string(), "{\"title\":\"Castus\"}\n".to_string());
        let failed = write_book(
            path.to_string_lossy().to_string(),
            changed,
            vec!["scenes/missing.prose".to_string()],
            true,
        );
        assert!(failed.unwrap_err().contains("missing"));
        let read = read_book(path.to_string_lossy().to_string()).unwrap();
        assert_eq!(read.get("scenes/opening.prose").unwrap(), "p One\n");
        fs::remove_dir_all(dir).unwrap();
    }
}
