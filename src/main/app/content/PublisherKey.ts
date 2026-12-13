import { createDecipheriv } from "node:crypto";
import payload from "./publisher-key.json";

// This encryption avoids plaintext distribution. A desktop client cannot hide
// a shared credential from someone who can reverse engineer its executable.
export function getPublisherKey(): string {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(payload.key, "base64"),
    Buffer.from(payload.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(payload.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
}
