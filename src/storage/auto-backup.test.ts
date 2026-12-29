import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { backupNeed, writeFolderBackup } from "./auto-backup";

const DAY = 864e5, now = 100 * DAY;
const base = { folder: false, allowed: false, lastFolder: 0, lastAny: 0, oldestProject: 0, snoozed: 0, now };

describe("daily folder backup", () => {
  it("writes once a day, asks for a click when the browser wants one, and otherwise reminds gently", () => {
    expect(backupNeed({ ...base, folder: true, allowed: true, lastFolder: now - 2 * DAY })).toBe("write");
    expect(backupNeed({ ...base, folder: true, allowed: true, lastFolder: now - DAY / 2 })).toBe("none");
    expect(backupNeed({ ...base, folder: true, lastFolder: now - 2 * DAY })).toBe("permission");
    expect(backupNeed({ ...base, folder: true, lastFolder: now - 2 * DAY, snoozed: now - 1 })).toBe("none");
    expect(backupNeed({ ...base })).toBe("none"); // no songs yet
    expect(backupNeed({ ...base, oldestProject: now - 3 * DAY })).toBe("none");
    expect(backupNeed({ ...base, oldestProject: now - 20 * DAY })).toBe("remind");
    expect(backupNeed({ ...base, oldestProject: now - 20 * DAY, lastAny: now - 2 * DAY })).toBe("none");
    expect(backupNeed({ ...base, oldestProject: now - 90 * DAY, snoozed: now - 5 * DAY })).toBe("none");
  });
  it("cleans up only its own old files", async () => {
    const files = new Map<string, unknown>([["holiday.jpg", 1], ["PulseForge Backup 2020-01-01.pfbackup", 1], ...Array.from({ length: 16 }, (_, i): [string, unknown] => [`PulseForge Daily Backup 2026-01-${String(i + 1).padStart(2, "0")}.pfbackup`, 1])]);
    const dir = {
      getFileHandle: async (n: string) => ({ createWritable: async () => ({ write: async (b: unknown) => { files.set(n, b); }, close: async () => {} }) }),
      removeEntry: async (n: string) => { files.delete(n); },
      async *keys() { yield* [...files.keys()]; },
    };
    const name = await writeFolderBackup(dir as never, new Date("2026-02-01T10:00:00Z"));
    expect(name).toBe("PulseForge Daily Backup 2026-02-01.pfbackup");
    expect(files.has("holiday.jpg") && files.has("PulseForge Backup 2020-01-01.pfbackup")).toBe(true);
    expect([...files.keys()].filter((f) => f.includes("Daily"))).toHaveLength(14);
    expect(files.has("PulseForge Daily Backup 2026-01-03.pfbackup")).toBe(false);
    expect(files.get(name)).toBeInstanceOf(Blob);
  });
});
