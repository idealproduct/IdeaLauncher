import { LOG_LIMIT, type LauncherLog } from "../../shared/logs";

export class LogStore {
  private entries: LauncherLog[] = [];
  private sequence = 0;
  append(
    message: string,
    source = "啟動器",
    level: LauncherLog["level"] = "info",
    sourceId?: string,
  ): LauncherLog {
    const entry = {
      id: ++this.sequence,
      timestamp: new Date().toISOString(),
      source,
      sourceId,
      level,
      message: String(message)
        .replace(
          /(Bearer\s+|(?:access_token|refresh_token|accessToken|refreshToken|x-api-key|minecraftAccessToken)["'\s:=]+)[^\s,"'}]+/gi,
          "$1[已隱藏]",
        )
        .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, "[已隱藏 API key]")
        .slice(0, 16000),
    };
    this.entries.push(entry);
    if (this.entries.length > LOG_LIMIT)
      this.entries.splice(0, this.entries.length - LOG_LIMIT);
    return entry;
  }
  snapshot(): LauncherLog[] {
    return this.entries.map((entry) => ({ ...entry }));
  }
}
