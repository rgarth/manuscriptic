import { invoke } from "@tauri-apps/api/core";
import type { BookLock } from "./bookLock.ts";
import type { CloudCopy } from "./cloudCopy.ts";
import type { BookStamp } from "./diskWatch.ts";

export function listFonts(): Promise<string[]> {
  return invoke<string[]>("list_fonts");
}

export function readFont(family: string, bold: boolean, italic: boolean): Promise<ArrayBuffer | number[]> {
  return invoke<ArrayBuffer | number[]>("read_font", { family, bold, italic });
}

export function documentsDirectory(): Promise<string> {
  return invoke<string>("documents_directory");
}

export function readBook(path: string): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("read_book", { path });
}

export function bookStamp(path: string): Promise<BookStamp | null> {
  return invoke<BookStamp | null>("book_stamp", { path });
}

export function cloudCopy(path: string): Promise<CloudCopy> {
  return invoke<CloudCopy>("cloud_copy", { path });
}

export function fetchCloudCopy(path: string): Promise<void> {
  return invoke("fetch_cloud_copy", { path });
}

export function readScrivener(path: string): Promise<{
  scrivx: string;
  content: Record<string, string>;
  notes: Record<string, string>;
  synopsis: Record<string, string>;
}> {
  return invoke("read_scrivener", { path });
}

export function readHistory(path: string): Promise<string | null> {
  return invoke<string | null>("read_history", { path });
}

export function fileExists(path: string): Promise<boolean> {
  return invoke<boolean>("file_exists", { path });
}

export function writeExport(path: string, bytes: Uint8Array): Promise<void> {
  return invoke("write_export", { path, bytes: Array.from(bytes) });
}

export function openCompiled(path: string): Promise<void> {
  return invoke("open_compiled", { path });
}

export function writeBook(
  path: string,
  files: Record<string, string>,
  keep: string[],
  overwrite: boolean,
): Promise<void> {
  return invoke("write_book", { path, files, keep, overwrite });
}

export function bookIsOpen(path: string): Promise<boolean> {
  return invoke<boolean>("book_is_open", { path });
}

export function raiseBookWindow(path: string): Promise<boolean> {
  return invoke<boolean>("raise_book_window", { path });
}

export function launchBooks(): Promise<string[]> {
  return invoke<string[]>("launch_books");
}

export function claimBookLock(path: string, holder: string): Promise<BookLock> {
  return invoke<BookLock>("claim_book_lock", { path, holder });
}

export function takeBookLock(path: string, holder: string): Promise<BookLock> {
  return invoke<BookLock>("take_book_lock", { path, holder });
}

export function refreshBookLock(path: string, holder: string): Promise<boolean> {
  return invoke<boolean>("refresh_book_lock", { path, holder });
}

export function releaseBookLock(path: string, holder: string): Promise<void> {
  return invoke("release_book_lock", { path, holder });
}

export function misspellings(text: string): Promise<{ from: number; to: number }[]> {
  return invoke("misspellings", { text });
}

export function spellingSuggestions(word: string): Promise<string[]> {
  return invoke("spelling_suggestions", { word });
}

export type ClipboardContents = { html: string | null; text: string | null };

/** The clipboard as the app reads it, or null where the web view must read it instead. */
export function clipboardContents(): Promise<ClipboardContents | null> {
  return invoke<ClipboardContents | null>("clipboard_contents");
}
