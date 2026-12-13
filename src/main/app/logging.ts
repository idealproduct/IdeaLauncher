import { BrowserWindow, ipcMain } from "electron";
import { format } from "node:util";
import { LogStore } from "./LogStore";
import type { LauncherLog } from "../../shared/logs";

export const logs = new LogStore();
let pending: LauncherLog[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
export function writeLog(
  message: string,
  source = "啟動器",
  level: LauncherLog["level"] = "info",
  sourceId?: string,
): void {
  pending.push(logs.append(message, source, level, sourceId));
  if (!timer)
    timer = setTimeout(() => {
      const batch = pending;
      pending = [];
      timer = undefined;
      for (const window of BrowserWindow.getAllWindows())
        if (!window.webContents.isDestroyed())
          window.webContents.send("logs:changed", batch);
    }, 100);
}
export function setupLogging(): void {
  ipcMain.handle("logs:list", () => logs.snapshot());
  ipcMain.handle(
    "logs:renderer",
    (_event, message: unknown, level: unknown) => {
      if (typeof message === "string")
        writeLog(
          message.slice(0, 16000),
          "介面",
          level === "info" || level === "warn" ? level : "error",
        );
    },
  );
  for (const method of ["log", "info", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      original(...args);
      writeLog(
        format(...args),
        "啟動器",
        method === "error" ? "error" : method === "warn" ? "warn" : "info",
      );
    };
  }
  writeLog("啟動器已啟動，本次日誌僅保留於記憶體");
}
