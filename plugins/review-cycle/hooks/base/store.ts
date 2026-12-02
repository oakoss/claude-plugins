// The plugin's store as the pure modules take it; `storeOf` in engine.ts binds it to `$`.
export type Store = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  keys: () => Promise<string[]>;
  delete: (key: string) => Promise<void>;
};
