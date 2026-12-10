import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { vi } from 'vitest';

if (!globalThis.fetch) {
  globalThis.fetch = vi.fn();
}
