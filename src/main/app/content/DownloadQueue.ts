import { randomUUID } from "crypto";
import type { DownloadTask, RestrictedDownload } from "../../../shared/content";

export class AwaitingDownloadFiles extends Error {}
export interface DownloadContext {
  id: string;
  signal: AbortSignal;
  commit(): void;
  update(patch: Partial<Omit<DownloadTask, "id" | "createdAt">>): void;
  requireFiles(files: RestrictedDownload[]): void;
}
interface Entry {
  controller: AbortController;
  task: DownloadTask;
  work: (context: DownloadContext) => Promise<{ instanceId?: string } | void>;
  cleanup?: () => Promise<void>;
}

// Work lives in the main process, independent of any page or renderer subscription.
// Waiting for manual files releases the queue so other downloads can continue.
export class DownloadQueue {
  private entries = new Map<string, Entry>();
  private running = false;
  constructor(private readonly changed: (tasks: DownloadTask[]) => void) {}

  snapshot(): DownloadTask[] {
    return structuredClone(
      [...this.entries.values()].map((entry) => entry.task),
    );
  }
  get(id: string): DownloadTask {
    const task = this.entries.get(id)?.task;
    if (!task) throw new Error("找不到下載項目");
    return structuredClone(task);
  }
  private publish(): void {
    this.changed(this.snapshot());
  }
  enqueue(
    name: string,
    kind: DownloadTask["kind"],
    work: Entry["work"],
    cleanup?: Entry["cleanup"],
  ): string {
    if (this.entries.size >= 100) {
      const oldest = [...this.entries.values()].find((entry) =>
        ["complete", "failed", "canceled"].includes(entry.task.status),
      );
      if (oldest) this.entries.delete(oldest.task.id);
      else throw new Error("下載佇列已滿，請等待目前項目完成");
    }
    const id = randomUUID(),
      now = Date.now();
    this.entries.set(id, {
      controller: new AbortController(),
      task: {
        id,
        name,
        kind,
        status: "queued",
        message: "已加入下載佇列",
        percent: 0,
        completedFiles: 0,
        totalFiles: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        createdAt: now,
        updatedAt: now,
        restrictedFiles: [],
        cancelable: true,
      },
      work,
      cleanup,
    });
    this.publish();
    queueMicrotask(() => void this.drain());
    return id;
  }
  update(id: string, patch: Parameters<DownloadContext["update"]>[0]): void {
    const entry = this.entries.get(id);
    if (!entry) throw new Error("找不到下載項目");
    entry.task = {
      ...entry.task,
      ...patch,
      id,
      createdAt: entry.task.createdAt,
      updatedAt: Date.now(),
    };
    entry.task.percent = Math.max(0, Math.min(100, entry.task.percent));
    this.publish();
  }
  resume(id: string): void {
    if (this.get(id).status !== "waiting")
      throw new Error("此項目目前不在等待檔案");
    this.update(id, {
      status: "queued",
      message: "本機檔案已就緒，等待接續安裝",
    });
    queueMicrotask(() => void this.drain());
  }
  async cancel(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error("找不到下載項目");
    if (["complete", "failed", "canceled"].includes(entry.task.status)) return;
    if (entry.task.cancelable === false)
      throw new Error("正在完成檔案提交，請稍候");
    const idle = ["queued", "waiting"].includes(entry.task.status);
    entry.controller.abort(new Error("使用者已取消下載"));
    this.update(id, {
      status: "canceling",
      message: "正在停止下載並清理檔案…",
      cancelable: false,
    });
    if (idle) {
      try {
        await entry.cleanup?.();
        entry.cleanup = undefined;
        this.update(id, {
          status: "canceled",
          message: "已取消下載",
          currentFile: undefined,
          directory: undefined,
        });
      } catch (error) {
        this.update(id, {
          status: "failed",
          message: `已停止下載，但清理失敗：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }
  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const entry = [...this.entries.values()].find(
          (entry) => entry.task.status === "queued",
        );
        if (!entry) break;
        const id = entry.task.id;
        const context: DownloadContext = {
          id,
          signal: entry.controller.signal,
          commit: () => {
            entry.controller.signal.throwIfAborted();
            this.update(id, { cancelable: false });
          },
          update: (patch) => {
            entry.controller.signal.throwIfAborted();
            this.update(id, patch);
          },
          requireFiles: (files) => {
            entry.controller.signal.throwIfAborted();
            this.update(id, { restrictedFiles: files });
            const missing = files.filter((file) => !file.received);
            if (missing.length) {
              this.update(id, {
                message: `共 ${files.length} 個檔案需由 CurseForge 下載，尚缺 ${missing.length} 個`,
              });
              throw new AwaitingDownloadFiles();
            }
          },
        };
        this.update(id, {
          status: "preparing",
          message: "檢查版本與必要依賴…",
        });
        let paused = false;
        let terminal: Parameters<DownloadContext["update"]>[0] = {};
        try {
          const result = await entry.work(context);
          entry.controller.signal.throwIfAborted();
          terminal = {
            status: "complete",
            message: "安裝完成",
            percent: 100,
            instanceId: result?.instanceId ?? entry.task.instanceId,
            currentFile: undefined,
          };
        } catch (error) {
          const canceled = entry.controller.signal.aborted;
          paused = !canceled && error instanceof AwaitingDownloadFiles;
          terminal = {
            status: canceled ? "canceling" : paused ? "waiting" : "failed",
            ...(paused
              ? {}
              : {
                  message: canceled
                    ? "正在清理已取消的下載…"
                    : error instanceof Error
                      ? error.message
                      : "下載或安裝失敗",
                }),
          };
          if (paused) this.update(id, terminal);
        } finally {
          if (!paused) {
            this.update(id, { cancelable: false });
            try {
              await entry.cleanup?.();
              entry.cleanup = undefined;
              this.update(id, {
                ...terminal,
                ...(entry.controller.signal.aborted
                  ? { status: "canceled" as const, message: "已取消下載" }
                  : {}),
                cancelable: false,
                directory: undefined,
                currentFile: undefined,
              });
            } catch (error) {
              this.update(id, {
                status: "failed",
                cancelable: false,
                message: `工作已停止，但暫存檔清理失敗：${error instanceof Error ? error.message : String(error)}`,
              });
            }
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
