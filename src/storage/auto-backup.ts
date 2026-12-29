/**
 * A backup a day into a folder you pick once (Chrome, Edge, the Mac app). Browsers without folder access,
 * or one that asks for permission again, get a gentle reminder instead.
 */
import { idb } from "./db";
import { exportBackup, lastBackupAt } from "./backup";
import { listProjects } from "./projects";

const DIR_KEY = "backupFolder", LAST_KEY = "lastFolderBackupAt", SNOOZE_KEY = "backupReminderSnoozedAt";
const DAY = 24 * 3600_000;
export const REMIND_AFTER_DAYS = 14;
const KEEP = 14;
const OURS = /^PulseForge Daily Backup \d{4}-\d{2}-\d{2}\.pfbackup$/;

type Folder = FileSystemDirectoryHandle & {
  queryPermission?(o: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission?(o: { mode: "readwrite" }): Promise<PermissionState>;
  keys(): AsyncIterable<string>;
};
type Picker = (o: { id: string; mode: "readwrite" }) => Promise<Folder>;
const picker = () => (typeof window === "undefined" ? undefined : (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker);

export const canPickFolder = (): boolean => !!picker();
const folder = () => idb.get<Folder>("kv", DIR_KEY).catch(() => undefined);

export interface FolderStatus { name: string | null; last: string | null; allowed: boolean }
export async function folderStatus(): Promise<FolderStatus> {
  const dir = await folder();
  return { name: dir?.name ?? null, last: (await idb.get<string>("kv", LAST_KEY).catch(() => undefined)) ?? null, allowed: !!dir && (await dir.queryPermission?.({ mode: "readwrite" }).catch(() => "denied")) === "granted" };
}

/** Needs a click. Returns the folder's name, or null when none was picked. */
export async function pickBackupFolder(): Promise<string | null> {
  try {
    const dir = await picker()!.call(window, { id: "pulseforge-backups", mode: "readwrite" });
    await idb.put("kv", dir, DIR_KEY);
    return dir.name;
  } catch (e) {
    if ((e as DOMException)?.name === "AbortError") return null;
    throw e;
  }
}
export const stopFolderBackups = (): Promise<unknown> => idb.delete("kv", DIR_KEY);

/** Write today's backup file. Our own older daily files beyond the last 14 are cleaned up; nothing else in the folder is touched. */
export async function writeFolderBackup(dir: Pick<Folder, "getFileHandle" | "removeEntry" | "keys">, now = new Date()): Promise<string> {
  const { blob } = await exportBackup({ quick: true });
  const name = `PulseForge Daily Backup ${now.toISOString().slice(0, 10)}.pfbackup`;
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(blob);
  await w.close(); // the old file is only replaced here, once the new one is complete
  const ours: string[] = [];
  for await (const f of dir.keys()) if (OURS.test(f)) ours.push(f);
  for (const f of ours.sort().slice(0, -KEEP)) await dir.removeEntry(f).catch(() => {});
  await idb.put("kv", now.toISOString(), LAST_KEY);
  return name;
}

/** From a click: may ask the browser for permission again. */
export async function backUpToFolderNow(): Promise<string | null> {
  const dir = await folder();
  if (!dir) return null;
  if (dir.requestPermission && (await dir.requestPermission({ mode: "readwrite" })) !== "granted") return null;
  return writeFolderBackup(dir);
}

export type BackupNeed = "none" | /** the folder is set but the browser wants a click first */ "permission" | "remind";
export function backupNeed(s: { folder: boolean; allowed: boolean; lastFolder: number; lastAny: number; oldestProject: number; snoozed: number; now: number }): BackupNeed | "write" {
  if (s.folder && s.now - s.lastFolder >= DAY) return s.allowed ? "write" : s.now - s.snoozed < DAY ? "none" : "permission";
  if (s.folder || !s.oldestProject) return "none";
  const wait = REMIND_AFTER_DAYS * DAY;
  return s.now - Math.max(s.lastAny, s.oldestProject, s.snoozed) > wait ? "remind" : "none";
}

/** Run at startup and every hour: writes the daily backup when it can, and says when the person is needed. */
export async function dailyBackup(): Promise<BackupNeed> {
  const dir = await folder();
  const st = await folderStatus();
  const time = (s: string | null | undefined) => (s ? Date.parse(s) || 0 : 0);
  const oldest = (await listProjects()).reduce((m, p) => Math.min(m, time(p.createdAt) || m), Infinity);
  const need = backupNeed({
    folder: !!dir, allowed: st.allowed, lastFolder: time(st.last), lastAny: time(await lastBackupAt()), oldestProject: Number.isFinite(oldest) ? oldest : 0,
    snoozed: (await idb.get<number>("kv", SNOOZE_KEY).catch(() => 0)) ?? 0, now: Date.now(),
  });
  if (need !== "write") return need;
  await writeFolderBackup(dir!);
  return "none";
}
export const snoozeBackupReminder = (): Promise<unknown> => idb.put("kv", Date.now(), SNOOZE_KEY);
