import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

globalThis.describe = describe;
globalThis.it = it;
globalThis.expect = expect;
globalThis.beforeEach = beforeEach;
globalThis.afterEach = afterEach;
globalThis.beforeAll = beforeAll;
globalThis.afterAll = afterAll;
globalThis.jasmine = {
  createSpy: (name) => createJasmineSpy(),
  createSpyObj: (name, methods) => {
    const obj = {};
    (methods || []).forEach((m) => {
      obj[m] = createJasmineSpy();
    });
    return obj;
  }
};
globalThis.spyOn = vi.spyOn;

function createJasmineSpy(implementation) {
  const fn = vi.fn(implementation);
  fn.and = {
    returnValue(value) {
      fn.mockReturnValue(value);

      return fn;
    },
    returnValues(...values) {
      fn.mockImplementation((...args) => {
        const value = values.shift();

        return value;
      });

      return fn;
    },
    callFake(fake) {
      fn.mockImplementation(fake);

      return fn;
    },
    callThrough() {
      return fn;
    },
    throwError(error) {
      fn.mockImplementation(() => {
        throw error instanceof Error ? error : new Error(error);
      });

      return fn;
    },
    stub() {
      fn.mockImplementation(() => undefined);

      return fn;
    }
  };
  fn.calls = {
    count: () => fn.mock.calls.length,
    any: () => fn.mock.calls.length > 0,
    argsFor: (i) => fn.mock.calls[i],
    mostRecent: () => ({ args: fn.mock.calls[fn.mock.calls.length - 1] }),
    all: () => fn.mock.calls.map((args) => ({ args })),
    reset: () => fn.mockClear()
  };

  return fn;
}

// Jasmine exposes boolean matchers that vitest/chai does not, so register
// them to let the repository's *Spec.js files run unchanged in the harness.
expect.extend({
  toBeTrue(received) {
    return { pass: received === true, message: () => `expected ${received} to be true` };
  },
  toBeFalse(received) {
    return { pass: received === false, message: () => `expected ${received} to be false` };
  },
  toBeUndefined(received) {
    return {
      pass: received === undefined,
      message: () => `expected ${received} to be undefined`
    };
  },
  toBeDefined(received) {
    return {
      pass: received !== undefined,
      message: () => `expected ${received} to be defined`
    };
  }
});
