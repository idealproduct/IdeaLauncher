import {
  recommendConcurrency,
  recommendedConcurrency,
} from "../src/main/app/content/DownloadConcurrency";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DownloadQueue } from "../src/main/app/content/DownloadQueue";
import { DownloadSettingsStore } from "../src/main/app/content/DownloadSettingsStore";
import {
  restrictedDownloads,
  officialDownloadUrl,
  verifyCurseFile,
} from "../src/main/app/content/ManualDownloads";
import { downloadContent } from "../src/main/app/content/CurseForge";
import { createHash } from "node:crypto";
import type { DownloadTask } from "../src/shared/content";
import type { InstallFile } from "../src/main/app/content/ContentInstaller";
import { parallelEach } from "../src/main/app/content/Parallel";
import {
  installContext,
  runInstallerTask,
} from "../src/main/app/installer/InstallContext";

const restrictedItem = (id: number): InstallFile => ({
  project: {
    id,
    name: `Mod ${id}`,
    kind: "mod",
    summary: "",
    authors: [],
    websiteUrl: `https://www.curseforge.com/minecraft/mc-mods/mod-${id}`,
    downloads: 0,
    available: false,
  },
  file: {
    id: id * 10,
    modId: id,
    displayName: "1.0",
    fileName: `mod-${id}.jar`,
    gameVersions: ["1.21.1", "Fabric"],
    releaseType: 1,
    fileDate: "",
    fileLength: 4,
    isAvailable: true,
    dependencies: [],
    hashes: [
      { algo: 1, value: createHash("sha1").update("test").digest("hex") },
    ],
  },
});

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    get resolve() {
      return resolve;
    },
  };
}
async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("all restricted files are enumerated and deduplicated before any browser consent", () => {
  const one = restrictedItem(1),
    two = restrictedItem(2),
    automatic = restrictedItem(3);
  automatic.project.available = true;
  const results = restrictedDownloads(
    [one, two, automatic, one],
    new Map([[one.file.id, "/downloaded/one.jar"]]),
  );
  assert.equal(results.length, 2);
  assert.equal(results[0].received, true);
  assert.equal(results[1].received, false);
  assert.equal(
    results[1].url,
    "https://www.curseforge.com/minecraft/mc-mods/mod-2/download/20",
  );
  assert.throws(() => officialDownloadUrl("http://www.curseforge.com/mod", 20));
  assert.throws(() =>
    officialDownloadUrl("https://curseforge.com.evil.test/mod", 20),
  );
});

test("batch file validation accepts only the exact pinned file, independent of filename", () => {
  verifyCurseFile(restrictedItem(1), Buffer.from("test"));
  assert.throws(() => verifyCurseFile(restrictedItem(1), Buffer.from("fake")));
  assert.throws(() =>
    verifyCurseFile(restrictedItem(1), Buffer.from("too-long")),
  );
});

test("enqueue returns immediately; jobs continue without a renderer and retain history/progress", async () => {
  const gate = deferred();
  const changes: DownloadTask[][] = [];
  const queue = new DownloadQueue((tasks) => changes.push(tasks));
  const id = queue.enqueue("Background mod", "mod", async (context) => {
    context.update({
      status: "downloading",
      downloadedBytes: 32,
      totalBytes: 64,
      totalFiles: 1,
      percent: 50,
    });
    await gate.promise;
    return { instanceId: "instance-a" };
  });
  assert.equal(queue.get(id).status, "queued");
  await tick();
  assert.equal(queue.get(id).status, "downloading");
  assert.equal(queue.get(id).percent, 50);
  assert.equal(queue.get(id).downloadedBytes, 32);
  gate.resolve();
  await tick();
  assert.equal(queue.get(id).status, "complete");
  assert.equal(queue.get(id).percent, 100);
  assert.equal(queue.get(id).instanceId, "instance-a");
  const snapshot = queue.snapshot();
  snapshot[0].name = "changed";
  assert.equal(queue.get(id).name, "Background mod");
  assert.ok(changes.some((tasks) => tasks[0].status === "downloading"));
});

test("waiting for grouped manual downloads releases the queue; resume completes only after all files arrive", async () => {
  const queue = new DownloadQueue(() => undefined);
  const items = [restrictedItem(1), restrictedItem(2)],
    files = new Map<number, string>();
  let executions = 0;
  const first = queue.enqueue("Restricted pack", "modpack", async (context) => {
    executions++;
    context.requireFiles(restrictedDownloads(items, files));
  });
  const second = queue.enqueue(
    "Automatic resource pack",
    "resourcepack",
    async () => undefined,
  );
  await tick();
  assert.equal(queue.get(first).status, "waiting");
  assert.equal(queue.get(first).restrictedFiles.length, 2);
  assert.equal(queue.get(second).status, "complete");
  files.set(10, "one.jar");
  queue.resume(first);
  await tick();
  assert.equal(queue.get(first).status, "waiting");
  assert.equal(
    queue.get(first).restrictedFiles.filter((file) => file.received).length,
    1,
  );
  files.set(20, "two.jar");
  queue.resume(first);
  await tick();
  assert.equal(queue.get(first).status, "complete");
  assert.equal(executions, 3);
});

test("queued work is serialized, a failed task cannot block later tasks, and cleanup runs once", async () => {
  const gate = deferred();
  const queue = new DownloadQueue(() => undefined);
  let cleanup = 0,
    secondStarted = false;
  const first = queue.enqueue(
    "Failure",
    "mod",
    async () => {
      await gate.promise;
      throw new Error("network failed");
    },
    async () => {
      cleanup++;
    },
  );
  const second = queue.enqueue("Next", "shader", async () => {
    secondStarted = true;
  });
  await tick();
  assert.equal(secondStarted, false);
  assert.equal(queue.get(second).status, "queued");
  gate.resolve();
  await tick();
  assert.equal(queue.get(first).status, "failed");
  assert.equal(queue.get(first).message, "network failed");
  assert.equal(queue.get(second).status, "complete");
  assert.equal(cleanup, 1);
});

test("HTTP byte progress is reported during the stream, not just after the file completes", async () => {
  const gate = deferred();
  const updates: number[] = [];
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(Buffer.from("te"));
      await gate.promise;
      controller.enqueue(Buffer.from("st"));
      controller.close();
    },
  });
  const result = downloadContent(
    "https://cdn.modrinth.com/test",
    [],
    64,
    async () => new Response(stream, { headers: { "content-length": "4" } }),
    (received, total) => {
      updates.push(received);
      assert.equal(total, 4);
    },
  );
  await tick();
  assert.ok(updates.includes(2));
  gate.resolve();
  assert.equal((await result).toString(), "test");
  assert.equal(updates.at(-1), 4);
});

test("download directory defaults to the OS location, persists changes, and can be reset", async () => {
  const root = await mkdtemp(join(tmpdir(), "idea-download-settings-"));
  try {
    const path = join(root, "settings.json"),
      original = join(root, "Downloads"),
      custom = join(root, "Custom");
    const store = new DownloadSettingsStore(path, original);
    assert.equal((await store.read()).directory, original);
    assert.equal((await store.read()).concurrency, recommendedConcurrency());
    await store.setConcurrency(6);
    await assert.rejects(store.setConcurrency(0));
    await assert.rejects(store.setConcurrency(37));
    await assert.rejects(store.setConcurrency(2.5));
    await store.save(custom);
    assert.equal(
      (await new DownloadSettingsStore(path, original).read()).directory,
      custom,
    );
    assert.equal(JSON.parse(await readFile(path, "utf8")).directory, custom);
    assert.equal((await store.read()).concurrency, 6);
    await assert.rejects(store.save("../relative"));
    await store.reset();
    assert.equal((await store.read()).directory, original);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("parallel downloads honor the limit and await every active worker before cleanup", async () => {
  let active = 0,
    peak = 0,
    finished = 0;
  const gate = deferred();
  const result = parallelEach([1, 2, 3, 4], 2, async () => {
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    finished++;
  });
  await tick();
  assert.equal(active, 2);
  gate.resolve();
  await result;
  assert.equal(peak, 2);
  assert.equal(finished, 4);
  const failureGate = deferred();
  let settled = false;
  const failed = parallelEach([1, 2, 3], 2, async (item) => {
    if (item === 1) throw new Error("failed");
    await failureGate.promise;
    settled = true;
  });
  const rejection = assert.rejects(failed, /failed/);
  await tick();
  assert.equal(settled, false);
  failureGate.resolve();
  await rejection;
  assert.equal(settled, true);
});

test("cancel queued and waiting jobs cleans once and never runs or resumes them", async () => {
  const queue = new DownloadQueue(() => undefined);
  let calls = 0,
    cleanup = 0;
  const queued = queue.enqueue(
    "queued",
    "mod",
    async () => {
      calls++;
    },
    async () => {
      cleanup++;
    },
  );
  await queue.cancel(queued);
  await tick();
  assert.equal(queue.get(queued).status, "canceled");
  assert.equal(calls, 0);
  const waiting = queue.enqueue(
    "waiting",
    "mod",
    async (context) =>
      context.requireFiles(restrictedDownloads([restrictedItem(1)], new Map())),
    async () => {
      cleanup++;
    },
  );
  await tick();
  assert.equal(queue.get(waiting).status, "waiting");
  await queue.cancel(waiting);
  await queue.cancel(waiting);
  assert.equal(queue.get(waiting).status, "canceled");
  assert.throws(() => queue.resume(waiting));
  assert.equal(cleanup, 2);
});

test("running cancellation aborts downloads and waits for workers before cleanup and next job", async () => {
  const queue = new DownloadQueue(() => undefined);
  const gate = deferred();
  let signal: AbortSignal | undefined;
  const order: string[] = [];
  const first = queue.enqueue(
    "running",
    "mod",
    async (context) => {
      signal = context.signal;
      await gate.promise;
      order.push("settled");
      context.update({ percent: 50 });
    },
    async () => {
      order.push("cleanup");
    },
  );
  const second = queue.enqueue("next", "mod", async () => {
    order.push("next");
  });
  await tick();
  await queue.cancel(first);
  assert.equal(signal?.aborted, true);
  assert.equal(queue.get(first).status, "canceling");
  assert.deepEqual(order, []);
  gate.resolve();
  await tick();
  assert.equal(queue.get(first).status, "canceled");
  assert.equal(queue.get(second).status, "complete");
  assert.deepEqual(order, ["settled", "cleanup", "next"]);
});

test("file commit disables cancellation and cleanup failure stays visible", async () => {
  const queue = new DownloadQueue(() => undefined);
  const gate = deferred();
  const id = queue.enqueue("commit", "mod", async (context) => {
    context.commit();
    await gate.promise;
  });
  await tick();
  await assert.rejects(queue.cancel(id), /提交/);
  gate.resolve();
  await tick();
  assert.equal(queue.get(id).status, "complete");
  const failed = queue.enqueue(
    "cleanup error",
    "mod",
    async () => undefined,
    async () => {
      throw new Error("disk locked");
    },
  );
  await tick();
  assert.equal(queue.get(failed).status, "failed");
  assert.match(queue.get(failed).message, /disk locked/);
});

test("HTTP downloads receive the task cancellation signal", async () => {
  const controller = new AbortController();
  let received: AbortSignal | undefined;
  const task = downloadContent(
    "https://cdn.modrinth.com/test",
    [],
    64,
    async (_url, init) => {
      received = init?.signal ?? undefined;
      return new Promise((_resolve, reject) =>
        received!.addEventListener("abort", () => reject(received!.reason), {
          once: true,
        }),
      );
    },
    undefined,
    controller.signal,
  );
  controller.abort(new Error("cancel fixture"));
  await assert.rejects(task, /cancel fixture/);
  assert.equal(received?.aborted, true);
});

test("loader cancellation waits for the installer to release resources", async () => {
  const controller = new AbortController();
  const gate = deferred();
  let reject!: (error: Error) => void;
  let finished = false;
  const result = installContext.run(
    { signal: controller.signal, concurrency: 2 },
    () =>
      runInstallerTask({
        startAndWait: () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          }),
        cancel: async () => {
          reject(new Error("loader canceled"));
          await gate.promise;
        },
      }),
  );
  const caught = assert.rejects(result, /loader canceled/).then(() => {
    finished = true;
  });
  controller.abort();
  await tick();
  assert.equal(finished, false);
  gate.resolve();
  await caught;
});
