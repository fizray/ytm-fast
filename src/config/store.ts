import fs from 'node:fs';
import path from 'node:path';

import { deepmerge } from 'deepmerge-ts';
import { app, shell } from 'electron';

import { defaultConfig as defaults } from './defaults';

type ChangeCallback = (
  newValue?: Record<string, unknown>,
  oldValue?: Record<string, unknown>,
) => void;

const clone = <T>(value: T): T => structuredClone(value);

const getNested = (obj: Record<string, unknown>, dotKey: string): unknown => {
  if (!dotKey.includes('.')) return obj[dotKey];
  const parts = dotKey.split('.');
  let cur: unknown = obj;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
};

const setNested = (
  obj: Record<string, unknown>,
  dotKey: string,
  value: unknown,
): void => {
  if (!dotKey.includes('.')) {
    obj[dotKey] = value;
    return;
  }
  const parts = dotKey.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const next = cur[part];
    if (!next || typeof next !== 'object') {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
};

class FastJsonStore {
  private readonly filePath: string;
  private data: Record<string, unknown>;
  private readonly listeners = new Set<ChangeCallback>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(defaultValues: Record<string, unknown>) {
    this.filePath = path.join(app.getPath('userData'), 'config.json');
    let parsed: Record<string, unknown> = {};
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const json = JSON.parse(raw);
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      }
    } catch {}

    this.data = deepmerge(defaultValues, parsed) as Record<string, unknown>;

    app.on('will-quit', () => {
      this.flushSync();
    });
  }

  get store(): Record<string, unknown> {
    return this.data;
  }

  get(key: string): unknown {
    return getNested(this.data, key);
  }

  set(key: string, value: unknown): void {
    const prev = this.listeners.size > 0 ? clone(this.data) : undefined;
    setNested(this.data, key, value);
    this.scheduleFlush();

    if (this.listeners.size > 0) {
      const next = clone(this.data);
      for (const cb of this.listeners) {
        cb(next, prev);
      }
    }
  }

  onDidAnyChange(cb: ChangeCallback): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  openInEditor(): void {
    this.flushSync();
    shell.openPath(this.filePath);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushAsync();
    }, 150);
  }

  private flushAsync(): void {
    const payload = JSON.stringify(this.data, null, '\t');
    const dir = path.dirname(this.filePath);
    fs.promises
      .mkdir(dir, { recursive: true })
      .then(() => fs.promises.writeFile(this.filePath, payload, 'utf-8'))
      .catch(() => {});
  }

  private flushSync(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(
        this.filePath,
        JSON.stringify(this.data, null, '\t'),
        'utf-8',
      );
    } catch {}
  }
}

export type IStore = FastJsonStore;

export const store: IStore = new FastJsonStore(
  defaults as unknown as Record<string, unknown>,
);
