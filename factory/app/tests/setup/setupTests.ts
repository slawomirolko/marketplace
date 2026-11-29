import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { FLOW_HEIGHT, FLOW_WIDTH } from "../test-utils/flow-size.ts";
import { recordUnhandledRequest, resetNetwork } from "../test-utils/network.ts";
import { server } from "../test-utils/server.ts";

class ResizeObserverStub {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element): void {
    this.callback([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve(): void {}
  disconnect(): void {}
}

class DOMMatrixReadOnlyStub {
  m22: number;
  constructor(transform?: string) {
    const scale = transform?.match(/scale\(([0-9.]+)\)/)?.[1];
    this.m22 = scale === undefined ? 1 : Number(scale);
  }
}

/** Node's jsdom can come without the Web Storage API; the viewer reads and writes its preferences there. */
if (!window.localStorage) {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, String(value));
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
globalThis.DOMMatrixReadOnly = DOMMatrixReadOnlyStub as unknown as typeof DOMMatrixReadOnly;
Object.defineProperties(HTMLElement.prototype, {
  offsetWidth: { configurable: true, get: () => FLOW_WIDTH },
  offsetHeight: { configurable: true, get: () => FLOW_HEIGHT },
});

beforeAll(() => server.listen({ onUnhandledRequest: recordUnhandledRequest }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  window.localStorage?.clear();
  window.history.replaceState(null, "", "/");
  const unhandled = resetNetwork();
  if (unhandled.length > 0) {
    throw new Error(`requests no handler answered: ${unhandled.join(", ")}`);
  }
});
afterAll(() => server.close());
