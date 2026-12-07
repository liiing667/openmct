import { TRIGGER } from '../../src/plugins/condition/utils/constants.js';
import { evaluateResults } from '../../src/plugins/condition/utils/evaluator.js';

describe('evaluate results (tri-state)', () => {
  const tests = [
    { name: 'allTrue', values: [true, true, true], any: true, all: true, not: false, xor: false },
    { name: 'oneTrue', values: [false, false, true], any: true, all: false, not: false, xor: true },
    { name: 'noneTrue', values: [false, false, false], any: false, all: false, not: true, xor: false },
    {
      name: 'allUndefined',
      values: [undefined, undefined],
      any: undefined,
      all: undefined,
      not: undefined,
      xor: undefined
    },
    {
      name: 'trueWithUndefined',
      values: [true, undefined],
      any: true,
      all: undefined,
      not: false,
      xor: undefined
    },
    {
      name: 'falseWithUndefined',
      values: [false, undefined],
      any: undefined,
      all: false,
      not: undefined,
      xor: undefined
    },
    { name: 'singleUndefined', values: [undefined], any: undefined, all: undefined, not: undefined, xor: undefined }
  ];

  Object.values(TRIGGER).forEach((trigger) => {
    it(`evaluates trigger ${trigger} across known and unknown inputs`, () => {
      tests.forEach((test) => {
        expect(evaluateResults(test.values, trigger)).toEqual(test[trigger]);
      });
    });
  });

  it('returns unknown for empty criteria for every trigger', () => {
    Object.values(TRIGGER).forEach((trigger) => {
      expect(evaluateResults([], trigger)).toBeUndefined();
      expect(evaluateResults(undefined, trigger)).toBeUndefined();
    });
  });

  it('does not treat a NOT condition as matched when telemetry is missing', () => {
    // regression: previously [undefined] made NOT return true immediately
    expect(evaluateResults([undefined], TRIGGER.NOT)).toBeUndefined();
    expect(evaluateResults([undefined, undefined], TRIGGER.NOT)).toBeUndefined();
    expect(evaluateResults([false, false], TRIGGER.NOT)).toBe(true);
    expect(evaluateResults([true, undefined], TRIGGER.NOT)).toBe(false);
  });

  it('only matches XOR once the count of true criteria is certain', () => {
    expect(evaluateResults([true], TRIGGER.XOR)).toBe(true);
    expect(evaluateResults([true, true], TRIGGER.XOR)).toBe(false);
    expect(evaluateResults([true, undefined], TRIGGER.XOR)).toBeUndefined();
  });
});
