import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountManager } from "../src/main/app/auth/AccountManager";
import type { MinecraftAccount } from "../src/main/app/auth/MicrosoftAuth";

const account = (
  id: string,
  expiresAt = Date.now() - 1000,
): MinecraftAccount => ({
  id,
  username: id,
  xboxXuid: id,
  xboxUhs: "fixture",
  minecraftAccessToken: "expired-fixture",
  expiresIn: 3600,
  expiresAt,
});

test("expired sessions renew once across concurrent callers and persist without changing selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "idea-auth-test-"));
  try {
    let calls = 0;
    const manager = new AccountManager(
      join(root, "accounts.json"),
      async (original) => {
        calls++;
        await new Promise((resolve) => setImmediate(resolve));
        return {
          ...original,
          minecraftAccessToken: "renewed-fixture",
          expiresAt: Date.now() + 3600_000,
        };
      },
    );
    manager.addAccount(account("one"));
    const [one, two] = await Promise.all([
      manager.getValidSelectedAccount(),
      manager.getValidSelectedAccount(),
    ]);
    assert.equal(calls, 1);
    assert.equal(one?.minecraftAccessToken, "renewed-fixture");
    assert.deepEqual(one, two);
    await manager.getValidSelectedAccount();
    assert.equal(calls, 1);
    assert.equal(
      new AccountManager(join(root, "accounts.json")).getSelectedAccount()
        ?.minecraftAccessToken,
      "renewed-fixture",
    );
    assert.equal(manager.getSelectedAccountId(), "one");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("renewal errors block launch without overwriting the stored account and can retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "idea-auth-test-"));
  try {
    let fails = true;
    const manager = new AccountManager(
      join(root, "accounts.json"),
      async (original) => {
        if (fails) throw new Error("session revoked");
        return { ...original, expiresAt: Date.now() + 3600_000 };
      },
    );
    manager.addAccount(account("one"));
    await assert.rejects(manager.getValidSelectedAccount(), /session revoked/);
    assert.equal(
      manager.getSelectedAccount()?.minecraftAccessToken,
      "expired-fixture",
    );
    fails = false;
    assert.equal((await manager.getValidSelectedAccount())?.id, "one");
    manager.removeAccount("one");
    assert.equal(await manager.getValidSelectedAccount(), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
