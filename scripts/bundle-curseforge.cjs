// Seal the publisher's locally configured key for distribution, without logging it.
if (!process.versions.electron) {
  const { spawnSync } = require("node:child_process");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require("electron"), [__filename], {
    env,
    windowsHide: true,
    encoding: "utf8",
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.status ?? 1;
} else {
  const { app, safeStorage } = require("electron");
  const { readFile, writeFile } = require("node:fs/promises");
  const { join } = require("node:path");
  const { randomBytes, createCipheriv } = require("node:crypto");
  app.setName("idealauncher");
  app
    .whenReady()
    .then(async () => {
      const secret = safeStorage.decryptString(
        await readFile(join(app.getPath("userData"), "curseforge-key.enc")),
      );
      if (!secret.trim() || /[\r\n\0]/.test(secret))
        throw new Error("Invalid configured publisher key");
      const key = randomBytes(32),
        iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([
        cipher.update(secret, "utf8"),
        cipher.final(),
      ]);
      const payload = {
        key: key.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        data: data.toString("base64"),
      };
      await writeFile(
        join(__dirname, "../src/main/app/content/publisher-key.json"),
        JSON.stringify(payload, null, 2) + "\n",
      );
      console.log("Publisher key sealed for the main-process bundle.");
      app.exit(0);
    })
    .catch(() => {
      console.error("Unable to seal the locally configured publisher key.");
      app.exit(1);
    });
}
