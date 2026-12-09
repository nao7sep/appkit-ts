import { powerSaveBlocker } from "electron";

export interface PowerBlockerBackend {
  start(type: "prevent-app-suspension"): number;
  stop(id: number): void;
}

/**
 * Refcounted power-save blocker preventing OS app suspension while one or more
 * active work leases are held. Supports `AbortSignal` auto-release, `setEnabled`,
 * `stop()` on quit, and `resume()` if quit is cancelled.
 */
export class WorkPowerBlocker {
  private active = 0;
  private enabled = true;
  private stopped = false;
  private blockerId: number | null = null;
  private backend: PowerBlockerBackend | null;

  constructor(backend: PowerBlockerBackend | null = powerSaveBlocker) {
    this.backend = backend;
  }

  get leaseCount(): number {
    return this.active;
  }

  get isActive(): boolean {
    return this.blockerId !== null;
  }

  connect(backend: PowerBlockerBackend): void {
    this.backend = backend;
    this.sync();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.sync();
  }

  acquire(signal?: AbortSignal): () => void {
    if (signal?.aborted || this.stopped) return () => {};

    this.active += 1;
    this.sync();

    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      signal?.removeEventListener("abort", release);
      this.active = Math.max(0, this.active - 1);
      this.sync();
    };

    signal?.addEventListener("abort", release, { once: true });
    return release;
  }

  stop(): void {
    this.stopped = true;
    this.sync();
  }

  resume(): void {
    this.stopped = false;
    this.sync();
  }

  private sync(): void {
    if (this.backend === null) return;
    if (this.enabled && !this.stopped && this.active > 0) {
      this.blockerId ??= this.backend.start("prevent-app-suspension");
    } else if (this.blockerId !== null) {
      this.backend.stop(this.blockerId);
      this.blockerId = null;
    }
  }
}
