import { availableParallelism, totalmem } from "node:os";

export function recommendConcurrency(
  cores: number,
  memoryBytes: number,
): number {
  // Two I/O workers per available CPU, bounded by RAM and the overall limit.
  const cpu = Math.max(1, Math.floor(cores) || 1) * 2;
  const memory = Math.max(1, Math.floor(memoryBytes / 1024 ** 3) * 2 || 1);
  return Math.min(36, cpu, memory);
}
export function recommendedConcurrency(): number {
  return recommendConcurrency(availableParallelism(), totalmem());
}
