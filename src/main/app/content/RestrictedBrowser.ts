import { BrowserWindow, Menu, session, WebContentsView } from "electron";
import { join } from "path";
import type { DownloadTask, RestrictedDownload } from "../../../shared/content";
import { safeRelativePath } from "./PackArchive";

type ActiveDownload = { item?: Electron.DownloadItem };
type DownloadHandler = (
  event: Electron.Event,
  item: Electron.DownloadItem,
  contents: Electron.WebContents,
) => void;

function matchesDownloadName(item: Electron.DownloadItem, name: string): boolean {
  if (item.getFilename().toLowerCase() === name.toLowerCase()) return true;
  try {
    const url = new URL(item.getURL());
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".forgecdn.net") &&
      decodeURIComponent(url.pathname.split("/").at(-1) ?? "").toLowerCase() ===
        name.toLowerCase()
    );
  } catch {
    return false;
  }
}

// One browser window owns all requested pages. No app preload or API key is
// exposed to these remote pages; files originate from normal website downloads.
export class RestrictedBrowser {
  private browserSession?: Electron.Session;
  private downloadHandlers = new Map<number, DownloadHandler>();
  private windows = new Map<string, BrowserWindow>();
  private pageIds = new Map<string, Set<number>>();
  private reloadPending = new Map<string, () => void>();
  private downloads = new Map<string, Map<number, ActiveDownload>>();
  constructor(
    private readonly options: {
      show?: boolean;
      createSession?: (partition: string) => Electron.Session;
    } = {},
  ) {}
  finish(taskId: string): void {
    const downloads = this.downloads.get(taskId);
    this.downloads.delete(taskId);
    for (const download of downloads?.values() ?? []) download.item?.cancel();
    const window = this.windows.get(taskId);
    if (window && !window.isDestroyed()) window.destroy();
  }

  open(
    task: DownloadTask,
    directory: string,
    callbacks: {
      progress: (
        file: RestrictedDownload,
        received: number,
        total: number,
      ) => void;
      downloaded: (file: RestrictedDownload, path: string) => Promise<void>;
      failed: (message: string) => void;
    },
  ): void {
    const downloads =
      this.downloads.get(task.id) ?? new Map<number, ActiveDownload>();
    const files = task.restrictedFiles.filter(
      (file) => !file.received && !downloads.has(file.fileId),
    );
    if (!files.length) {
      if (downloads.size) return;
      throw new Error("此項目沒有待下載的受限檔案");
    }
    const existing = this.windows.get(task.id);
    if (existing && !existing.isDestroyed()) {
      if (files.every((file) => this.pageIds.get(task.id)?.has(file.fileId))) {
        this.reloadPending.get(task.id)?.();
        return;
      }
      existing.destroy();
    }
    const browserSession = this.getSession();
    const window = new BrowserWindow({
      show: this.options.show ?? true,
      width: 1100,
      height: 800,
      minWidth: 640,
      minHeight: 480,
      title: `CurseForge 批次下載 · ${files.length} 個檔案`,
      backgroundColor: "#101d26",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.windows.set(task.id, window);
    const pageIds = new Set(files.map((file) => file.fileId));
    this.pageIds.set(task.id, pageIds);
    const views = files.map((file) => ({
      file,
      view: new WebContentsView({
        webPreferences: {
          session: browserSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      }),
    }));
    type Page = (typeof views)[number];
    let selected: Page | undefined;
    let waitingForFirstPage = true;
    const isPending = ({ file }: Page): boolean => pageIds.has(file.fileId);
    const canLoad = (page: Page): boolean =>
      isPending(page) && (!waitingForFirstPage || page === views[0]);
    const loadPage = (page: Page): void => {
      const { file, view } = page;
      void view.webContents.loadURL(file.url).catch(() => {
        if (isPending(page))
          callbacks.failed(`「${file.projectName}」下載頁載入失敗，請重試`);
      });
    };
    const fit = (): void => {
      const [width, height] = window.getContentSize();
      selected?.view.setBounds({ x: 0, y: 0, width, height });
    };
    const select = (item: Page | undefined): void => {
      if (selected === item) return;
      if (selected) window.contentView.removeChildView(selected.view);
      selected = item;
      if (!item) return;
      window.contentView.addChildView(item.view);
      window.setTitle(`CurseForge · ${item.file.projectName}`);
      fit();
    };
    const updateMenu = (): void => {
      const pending = views.filter(isPending);
      window.setMenu(
        Menu.buildFromTemplate([
          {
            label: `下載頁面（${pending.length}）`,
            submenu: pending.map((item) => ({
              label: item.file.projectName.replace(/&/g, "&&"),
              enabled: canLoad(item),
              click: () => {
                if (canLoad(item)) select(item);
              },
            })),
          },
          {
            label: "重新載入目前頁面",
            enabled: !!selected && canLoad(selected),
            click: () => {
              if (selected && canLoad(selected))
                selected.view.webContents.reload();
            },
          },
          { label: "關閉下載視窗", click: () => window.close() },
        ]),
      );
    };
    const loadRemaining = (): void => {
      if (!waitingForFirstPage || window.isDestroyed()) return;
      waitingForFirstPage = false;
      browserSession.cookies.removeListener("changed", onCookieChanged);
      updateMenu();
      for (const page of views.slice(1)) {
        if (isPending(page)) loadPage(page);
      }
    };
    const onCookieChanged = (
      _event: Electron.Event,
      cookie: Electron.Cookie,
      _cause: string,
      removed: boolean,
    ): void => {
      if (
        !removed &&
        cookie.name === "cf_clearance" &&
        ["curseforge.com", "www.curseforge.com"].includes(
          cookie.domain?.replace(/^\./, "") ?? "",
        )
      )
        loadRemaining();
    };
    this.reloadPending.set(task.id, () => {
      const pending = views.filter(canLoad);
      if (!pending.length) return;
      window.show();
      window.focus();
      for (const { view } of pending) view.webContents.reload();
    });
    window.on("resize", fit);
    const onDownload = (
      event: Electron.Event,
      item: Electron.DownloadItem,
      contents: Electron.WebContents,
    ): void => {
      const match = views.find(
        (page) => isPending(page) && page.view.webContents.id === contents.id,
      );
      if (!match) {
        event.preventDefault();
        return;
      }
      let name: string;
      try {
        name = safeRelativePath(match.file.fileName);
      } catch {
        event.preventDefault();
        callbacks.failed("下載檔名不正確");
        return;
      }
      if (name.includes("/") || !matchesDownloadName(item, name)) {
        event.preventDefault();
        callbacks.failed(
          `下載檔名與「${match.file.projectName}」的指定版本不符`,
        );
        return;
      }
      // Each official page owns a unique file-ID subdirectory, avoiding collisions.
      item.setSavePath(join(directory, String(match.file.fileId), name));
      const fileId = match.file.fileId;
      downloads.set(fileId, { item });
      this.downloads.set(task.id, downloads);
      item.on("updated", () =>
        callbacks.progress(
          match.file,
          item.getReceivedBytes(),
          item.getTotalBytes(),
        ),
      );
      item.once("done", async (_event, state) => {
        if (this.downloads.get(task.id) !== downloads) return;
        downloads.set(fileId, {});
        try {
          if (state !== "completed")
            throw new Error(
              `「${match.file.projectName}」下載未完成，可重新開啟頁面下載`,
            );
          await callbacks.downloaded(match.file, item.getSavePath());
          match.file.received = true;
        } catch (error) {
          if (this.downloads.get(task.id) === downloads)
            callbacks.failed(
              error instanceof Error ? error.message : "檔案驗證失敗",
            );
        } finally {
          downloads.delete(fileId);
          if (!downloads.size && this.downloads.get(task.id) === downloads)
            this.downloads.delete(task.id);
        }
      });
      pageIds.delete(fileId);
      if (selected === match) select(views.find(isPending));
      updateMenu();
      // Let Electron finish initializing the download before closing its source.
      setImmediate(() => {
        if (window.isDestroyed()) return;
        if (!contents.isDestroyed())
          contents.close({ waitForBeforeUnload: false });
        if (!pageIds.size) window.destroy();
        else loadRemaining();
      });
    };
    const contentsIds = views.map(({ view }) => view.webContents.id);
    for (const id of contentsIds) this.downloadHandlers.set(id, onDownload);
    window.on("closed", () => {
      browserSession.cookies.removeListener("changed", onCookieChanged);
      for (const id of contentsIds) this.downloadHandlers.delete(id);
      if (this.windows.get(task.id) === window) {
        this.windows.delete(task.id);
        this.pageIds.delete(task.id);
        this.reloadPending.delete(task.id);
      }
      for (const { view } of views) {
        const contents = view.webContents;
        if (contents && !contents.isDestroyed()) contents.close();
      }
    });
    select(views[0]);
    updateMenu();
    for (const { view } of views) {
      view.webContents.setWindowOpenHandler(({ url }) => {
        try {
          const target = new URL(url);
          if (
            target.protocol === "https:" &&
            target.hostname.endsWith(".forgecdn.net")
          )
            view.webContents.downloadURL(url);
          else if (
            target.protocol === "https:" &&
            ["www.curseforge.com", "curseforge.com"].includes(target.hostname)
          )
            void view.webContents.loadURL(url).catch(() => undefined);
        } catch {
          /* Reject unrelated popups. */
        }
        return { action: "deny" };
      });
      view.webContents.on("will-navigate", (event, url) => {
        try {
          const target = new URL(url);
          if (
            target.protocol !== "https:" ||
            !(
              ["www.curseforge.com", "curseforge.com"].includes(
                target.hostname,
              ) || target.hostname.endsWith(".forgecdn.net")
            )
          )
            event.preventDefault();
        } catch {
          event.preventDefault();
        }
      });
    }
    if (views.length > 1)
      browserSession.cookies.on("changed", onCookieChanged);
    loadPage(views[0]);
  }

  private getSession(): Electron.Session {
    if (!this.browserSession) {
      const partition = "curseforge-download";
      this.browserSession =
        this.options.createSession?.(partition) ??
        session.fromPartition(partition);
      this.browserSession.setPermissionRequestHandler(
        (_webContents, _permission, callback) => callback(false),
      );
      this.browserSession.on("will-download", (event, item, contents) => {
        const handler = contents && this.downloadHandlers.get(contents.id);
        if (handler) handler(event, item, contents);
        else event.preventDefault();
      });
    }
    return this.browserSession;
  }
}
