import * as React from 'react';
import { IconShieldOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/client';

import { name } from '../shared';
import type { ClientContext } from './context';
import { bindLocale, localized, text } from './locale';
import { Settings } from './pages/Settings';

export const inject = ['slots', 'locale'];

export function apply(ctx: ClientContext) {
  if ('dshDesktop' in window) return;
  bindLocale(ctx.locale);

  // Order 25 is the remote-connection section, which cordis.patch.yml turns off for the web profile.
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: name, order: 25, label: () => text.title }, localized(Settings)),
  );
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: name, order: 25 }, ({ size }: { size: number }) => (
      <IconShieldOutlineMedium size={size} />
    )),
  );
}
