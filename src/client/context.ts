import type { ComponentType } from 'react';

export interface ClientContext {
  slots: {
    inject(slot: string, register: () => unknown): void;
    register<P>(
      options: { name: string; id: string; order: number; label?: () => string },
      view: ComponentType<P>,
    ): unknown;
  };
  locale: {
    getSnapshot(): { active: string };
    subscribe(fn: () => void): () => void;
  };
}
