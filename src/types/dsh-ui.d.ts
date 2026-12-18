// DSH provides these primitives through the client module loader.
declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type { ComponentPropsWithRef, ComponentType, ReactElement, ReactNode } from 'react';

  export const Button: ComponentType<
    ComponentPropsWithRef<'button'> & {
      variant?: 'primary' | 'ghost' | 'outline';
      size?: 'sm' | 'md';
    }
  >;
  export const Modal: ComponentType<{
    open: boolean;
    title: string;
    closeLabel: string;
    onClose: () => void;
    backdropBlur?: boolean;
    className?: string;
    contentClassName?: string;
    footer: ReactNode;
    children: ReactNode;
  }>;
  export const Switch: ComponentType<{
    label: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
  }>;
  export const StateDot: ComponentType<{ state: 'ongoing' }>;
  export const Toast: ComponentType<{ text: string; tone: 'success'; onDone: () => void }>;
  export const Input: ComponentType<ComponentPropsWithRef<'input'>>;
  export const Tag: ComponentType<{ tone: 'neutral'; children: ReactNode }>;
  export const Tooltip: ComponentType<{
    label: string;
    side: 'top';
    delayMs: number;
    portal: boolean;
    disabled?: boolean;
    children: ReactElement;
  }>;
  export function useClipboardCopy(text: string): { copied: boolean; onCopy: () => void };
  type Icon = ComponentType<{ size?: number }>;
  export const IconCheckOutlineRegular: Icon;
  export const IconCopyOutlineRegular: Icon;
  export const IconShieldOutlineMedium: Icon;
  export const IconTrashOutlineRegular: Icon;
  export const IconUserOutlineRegular: Icon;
  export const IconWarningOutlineRegular: Icon;
}
