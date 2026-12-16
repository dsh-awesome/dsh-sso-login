import { mockProvider } from './provider.mjs';

// Loaded only into the isolated CLI test process.
globalThis.fetch = mockProvider();
