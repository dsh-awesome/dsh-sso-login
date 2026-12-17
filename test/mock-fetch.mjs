// Preloaded with --import into the DSH process that harness.mjs starts, so discovery and the token exchange stay offline.
import { mockProvider } from './provider.mjs';

globalThis.fetch = mockProvider();
