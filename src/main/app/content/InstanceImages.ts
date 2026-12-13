import { readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { downloadContent } from "./CurseForge";

const MAX_ICON_BYTES = 2 * 1024 * 1024;
export function imageDataUrl(data: Buffer): string | undefined {
  if (!data.length || data.length > MAX_ICON_BYTES) return undefined;
  const mime =
    data.length >= 24 &&
    data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? "image/png"
      : data.length >= 4 &&
          data[0] === 255 &&
          data[1] === 216 &&
          data[2] === 255
        ? "image/jpeg"
        : data.length >= 12 &&
            data.toString("ascii", 0, 4) === "RIFF" &&
            data.toString("ascii", 8, 12) === "WEBP"
          ? "image/webp"
          : undefined;
  return mime ? `data:${mime};base64,${data.toString("base64")}` : undefined;
}
export function savedIcon(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_ICON_BYTES * 1.4)
    return undefined;
  const match = value.match(
    /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/,
  );
  return match ? imageDataUrl(Buffer.from(match[1], "base64")) : undefined;
}
export async function localInstanceIcon(
  root: string,
): Promise<string | undefined> {
  for (const name of ["icon.png", "pack.png", "instance.png"]) {
    try {
      const path = join(root, name);
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_ICON_BYTES)
        continue;
      const icon = imageDataUrl(await readFile(path));
      if (icon) return icon;
    } catch {
      /* Missing or unreadable optional image uses the default. */
    }
  }
  return undefined;
}
export async function projectIcon(
  url: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  return imageDataUrl(
    await downloadContent(url, [], MAX_ICON_BYTES, fetch, undefined, signal),
  );
}
