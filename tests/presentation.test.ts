import test from "node:test";
import assert from "node:assert/strict";
import { LogStore } from "../src/main/app/LogStore";
import { LOG_LIMIT } from "../src/shared/logs";
import { recommendConcurrency } from "../src/main/app/content/DownloadConcurrency";
import {
  imageDataUrl,
  savedIcon,
  localInstanceIcon,
} from "../src/main/app/content/InstanceImages";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
test("session logs survive reader recreation, redact credentials, and reset with a new session", () => {
  const store = new LogStore();
  store.append("installing", "Pack", "info", "pack-id");
  store.append(
    "Bearer token123 access_token: secret refreshToken: other",
    "Auth",
    "warn",
  );
  const one = store.snapshot(),
    two = store.snapshot();
  assert.deepEqual(one, two);
  assert.ok(
    !two[1].message.includes("token123") &&
      !two[1].message.includes("secret") &&
      !two[1].message.includes("other"),
  );
  one[0].message = "mutated";
  assert.equal(store.snapshot()[0].message, "installing");
  assert.equal(new LogStore().snapshot().length, 0);
  for (let i = 0; i < LOG_LIMIT; i++) store.append(String(i));
  assert.equal(store.snapshot().length, LOG_LIMIT);
  assert.equal(store.snapshot().at(-1)?.id, LOG_LIMIT + 2);
});
test("automatic download workers reflect available CPU/RAM and never exceed 36", () => {
  const gb = 1024 ** 3;
  assert.equal(recommendConcurrency(2, 4 * gb), 4);
  assert.equal(recommendConcurrency(16, 4 * gb), 8);
  assert.equal(recommendConcurrency(8, 16 * gb), 16);
  assert.equal(recommendConcurrency(64, 128 * gb), 36);
  assert.equal(recommendConcurrency(1, gb), 2);
  assert.equal(recommendConcurrency(0, 0), 1);
});
test("instance images use safe embedded raster data and discover existing local icons", async () => {
  const icon = imageDataUrl(png);
  assert.ok(icon?.startsWith("data:image/png;base64,"));
  assert.equal(savedIcon(icon), icon);
  assert.equal(savedIcon("https://untrusted.test/icon.svg"), undefined);
  assert.equal(
    imageDataUrl(Buffer.from('<svg onload="alert(1)"/>')),
    undefined,
  );
  assert.equal(imageDataUrl(Buffer.alloc(3 * 1024 ** 2)), undefined);
  const root = await mkdtemp(join(tmpdir(), "idea-icon-"));
  try {
    assert.equal(await localInstanceIcon(root), undefined);
    await writeFile(join(root, "icon.png"), png);
    assert.equal(await localInstanceIcon(root), icon);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
