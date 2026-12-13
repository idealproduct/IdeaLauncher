import { recommendedConcurrency } from "./DownloadConcurrency";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { dirname, isAbsolute, resolve } from "path";

export class DownloadSettingsStore {
  private pending = Promise.resolve();
  constructor(
    private readonly path: string,
    private readonly defaultDirectory: string,
  ) {}
  async read(): Promise<{
    directory: string;
    concurrency: number;
    recommendedConcurrency: number;
  }> {
    try {
      const value = JSON.parse(await readFile(this.path, "utf8"));
      if (typeof value.directory !== "string" || !isAbsolute(value.directory))
        throw new Error("下載資料夾設定不正確");
      return {
        directory: value.directory,
        concurrency: this.validateConcurrency(
          value.concurrency ?? recommendedConcurrency(),
        ),
        recommendedConcurrency: recommendedConcurrency(),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return {
          directory: this.defaultDirectory,
          concurrency: recommendedConcurrency(),
          recommendedConcurrency: recommendedConcurrency(),
        };
      throw error;
    }
  }
  private validateConcurrency(value: number): number {
    if (!Number.isInteger(value) || value < 1 || value > 36)
      throw new Error("下載線程數必須介於 1–36");
    return value;
  }
  async save(
    directory: string,
    concurrency?: number,
  ): Promise<{
    directory: string;
    concurrency: number;
    recommendedConcurrency: number;
  }> {
    if (
      typeof directory !== "string" ||
      !isAbsolute(directory) ||
      directory.includes("\0")
    )
      throw new Error("下載資料夾必須是完整路徑");
    const pending = this.pending
      .catch(() => undefined)
      .then(async () => {
        const value = {
          directory: resolve(directory),
          concurrency: this.validateConcurrency(
            concurrency ?? (await this.read()).concurrency,
          ),
        };
        await mkdir(value.directory, { recursive: true });
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(`${this.path}.tmp`, JSON.stringify(value, null, 2));
        await rename(`${this.path}.tmp`, this.path);
      });
    this.pending = pending;
    await pending;
    return this.read();
  }
  async setConcurrency(
    value: number,
  ): Promise<{
    directory: string;
    concurrency: number;
    recommendedConcurrency: number;
  }> {
    this.validateConcurrency(value);
    return this.save((await this.read()).directory, value);
  }
  reset(): Promise<{
    directory: string;
    concurrency: number;
    recommendedConcurrency: number;
  }> {
    return this.save(this.defaultDirectory);
  }
}
