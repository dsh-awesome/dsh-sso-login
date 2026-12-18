import type { ComponentType } from 'react';

type Result<T> = { ok: true; value: T } | { ok: false };
type Change = { application: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled' };
interface Bundle {
  name: string;
  installed: boolean;
  enabled: boolean;
  error?: unknown;
  readOnlyReason?: string;
}

export interface PluginManager {
  listBundles(options: { names: string[] }): Promise<Result<Bundle[]>>;
  installBundle(spec: string, options: { enabled: boolean }): Promise<Result<Change>>;
  setBundleEnabled(name: string, enabled: boolean): Promise<Result<Change>>;
}

export interface ToolCall {
  phase: 'preparing' | 'start' | 'result';
  callId: string;
}

export interface ClientContext {
  remote: { pluginManager: PluginManager };
  slots: {
    inject(slot: string, register: () => unknown): void;
    register<P>(
      options:
        | { name: string; id: string; order: number; label?: () => string }
        | { name: 'tool.call.toolview'; key: string },
      view: ComponentType<P>,
    ): unknown;
  };
  locale: {
    getSnapshot(): { active: string };
    subscribe(fn: () => void): () => void;
  };
}
