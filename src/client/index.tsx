import * as React from 'react';
import { IconShieldOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/client';

import { name } from '../shared';
import { cordisRoot, type ClientContext } from './context';
import { bindLocale, localized, text } from './locale';
import { ToolReview } from './components/ToolReview';
import { Settings } from './pages/Settings';

const desktop = 'dshDesktop' in window;
// On desktop, remote connection and Web Bridge use 25 and 26. DSH Web has neither section.
const order = desktop ? 27 : 25;
export const inject = ['slots', 'locale', ...(desktop ? ['remote', 'remote.pluginManager'] : [])];

export function apply(ctx: ClientContext) {
  bindLocale(ctx.locale);
  // DSH links module-owned sections from Components. Register at the root, but let this plugin dispose the section.
  ctx.slots.inject('settings.section', () =>
    ctx[cordisRoot].slots.register(
      { name: 'settings.section', id: name, registrant: name, order, label: () => text.title },
      localized(() => <Settings manager={desktop ? ctx.remote.pluginManager : undefined} />),
    ),
  );
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: name, order }, ({ size }: { size: number }) => (
      <IconShieldOutlineMedium size={size} />
    )),
  );
  ctx.slots.inject('tool.call.toolview', () =>
    ctx.slots.register({ name: 'tool.call.toolview', key: 'sso_login' }, localized(ToolReview)),
  );
}
