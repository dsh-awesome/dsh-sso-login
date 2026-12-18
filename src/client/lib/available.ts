import { settingsPath } from '../../shared';

/**
 * The settings route exists only where single sign-on runs: DSH Web, or the desktop profile with Web Bridge.
 * Without the X-DSH-SSO-Login header the route answers 403 and no settings, while a missing route is a 404.
 * DSH routes only the registered methods, so HEAD would be a 404 either way. Any answer but 404 shows the
 * section, so a failed request still gets the page's own retry.
 */
export async function available() {
  try {
    const response = await fetch(new URL(settingsPath.slice(1), document.baseURI), {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    return response.status !== 404;
  } catch {
    return true;
  }
}
