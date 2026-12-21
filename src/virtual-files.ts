import type { VirtualFile } from "@marko/compiler/core";

// An entry can emit modules beside a different template. Several entries
// may share one, and an edit can remove just one of those imports.
export class VirtualFiles {
  private readonly batches = new Map<string, readonly VirtualFile[]>();
  private readonly files = new Map<string, Map<string, VirtualFile>>();
  private readonly stale = new Set<string>();

  publish(producer: string, files: readonly VirtualFile[]) {
    this.stale.delete(producer);
    const previous = this.batches.get(producer);
    if (previous) {
      this.batches.delete(producer);
      for (const { id } of previous) {
        const producers = this.files.get(id)!;
        producers.delete(producer);
        if (!producers.size) this.files.delete(id);
      }
    }

    if (!files.length) return;
    this.batches.set(producer, files);
    for (const file of files) {
      let producers = this.files.get(file.id);
      if (!producers) this.files.set(file.id, (producers = new Map()));
      producers.set(producer, file);
    }
  }

  invalidate(producer: string) {
    const files = this.batches.get(producer);
    if (files) this.stale.add(producer);
    return files;
  }

  get(id: string) {
    const producers = this.files.get(id);
    if (producers) {
      for (const [producer, file] of producers) {
        if (!this.stale.has(producer)) return file;
      }
    }
  }

  producers(id: string): ReadonlyMap<string, VirtualFile> | undefined {
    return this.files.get(id);
  }
}
