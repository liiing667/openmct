import Condition from '../../src/plugins/condition/Condition.js';
import TelemetryCriterion from '../../src/plugins/condition/criterion/TelemetryCriterion.js';
import AllTelemetryCriterion from '../../src/plugins/condition/criterion/AllTelemetryCriterion.js';
import { TRIGGER } from '../../src/plugins/condition/utils/constants.js';

const testTelemetryObject = {
  identifier: { namespace: '', key: 'test-object' },
  type: 'test-object',
  name: 'Test Object',
  telemetry: {
    valueMetadatas: [
      { key: 'value', source: 'value', name: 'Value' },
      { key: 'utc', source: 'utc', name: 'Time', format: 'utc', hints: { domain: 1 } }
    ]
  }
};

function buildOpenmct() {
  return {
    objects: {
      makeKeyString: (id) => id.key,
      areIdsEqual: (a, b) => a?.key === b?.key
    },
    telemetry: {
      isTelemetryObject: () => true,
      subscribe: () => () => {},
      getMetadata: () => testTelemetryObject.telemetry,
      getValueFormatter: () => ({ parse: (v) => v }),
      request: () => Promise.resolve([]),
      isStale: () => Promise.resolve(undefined),
      subscribeToStaleness: () => () => {}
    },
    time: {
      getTimeSystem: () => ({ key: 'utc' }),
      getAllTimeSystems: () => [{ key: 'utc' }],
      getBounds: () => ({ start: 0, end: Number.MAX_SAFE_INTEGER }),
      getContextForView: () => ({}),
      on: () => () => {},
      off: () => {}
    }
  };
}

function buildDefinition(overrides = {}) {
  return {
    id: 'condition-1',
    configuration: {
      name: 'Test condition',
      output: 'output',
      trigger: TRIGGER.ALL,
      criteria: [
        {
          id: 'criterion-1',
          telemetry: { namespace: '', key: 'test-object' },
          operation: 'equalTo',
          input: ['5'],
          metadata: 'value'
        }
      ],
      ...overrides
    }
  };
}

describe('Condition editing lifecycle', () => {
  let openmct;
  let conditionManager;

  beforeEach(() => {
    openmct = buildOpenmct();
    conditionManager = {
      telemetryObjects: { 'test-object': testTelemetryObject },
      updateCurrentCondition: () => {},
      updateConditionDescription: (condition) => {
        condition.updateDescription();

        return condition.summary;
      }
    };
  });

  it('creates a telemetry criterion from the definition', () => {
    const condition = new Condition(buildDefinition(), openmct, conditionManager);
    expect(condition.criteria).toHaveLength(1);
    expect(condition.criteria[0]).toBeInstanceOf(TelemetryCriterion);
  });

  it('updates an existing criterion without throwing (regression: unsubscribe is not a function)', () => {
    const condition = new Condition(buildDefinition(), openmct, conditionManager);
    const oldCriterion = condition.criteria[0];
    const destroySpy = vi.spyOn(oldCriterion, 'destroy');

    const updatedConfig = {
      id: 'criterion-1',
      telemetry: { namespace: '', key: 'test-object' },
      operation: 'greaterThan',
      input: ['3'],
      metadata: 'value'
    };

    expect(() => condition.updateCriterion('criterion-1', updatedConfig)).not.toThrow();
    expect(destroySpy).toHaveBeenCalled();
    expect(condition.criteria).toHaveLength(1);
    expect(condition.criteria[0]).not.toBe(oldCriterion);
    expect(condition.criteria[0].operation).toBe('greaterThan');
  });

  it('switches criterion implementation when changing to any/all telemetry', () => {
    const condition = new Condition(buildDefinition(), openmct, conditionManager);

    condition.updateCriterion('criterion-1', {
      id: 'criterion-1',
      telemetry: 'any',
      operation: 'greaterThan',
      input: ['3'],
      metadata: 'value'
    });

    expect(condition.criteria[0]).toBeInstanceOf(AllTelemetryCriterion);
  });

  it('destroys all criteria and leaves an empty collection', () => {
    const condition = new Condition(buildDefinition(), openmct, conditionManager);
    const destroySpy = vi.spyOn(condition.criteria[0], 'destroy');

    expect(condition.destroyCriteria()).toBe(true);
    expect(destroySpy).toHaveBeenCalled();
    expect(condition.criteria).toHaveLength(0);
  });

  it('evaluates to unknown while a criterion has no telemetry, and to a boolean afterwards', () => {
    const condition = new Condition(buildDefinition(), openmct, conditionManager);
    const latestDataTable = new Map();

    condition.updateResult(latestDataTable, 'test-object');
    expect(condition.result).toBeUndefined();

    latestDataTable.set('test-object', { value: 5, utc: 1, id: 'test-object' });
    condition.updateResult(latestDataTable, 'test-object');
    expect(condition.result).toBe(true);
  });

  it('force re-evaluates even when the changed telemetry is not used by the condition', () => {
    const condition = new Condition(buildDefinition(), openmct, conditionManager);
    const latestDataTable = new Map([
      ['test-object', { value: 9, utc: 1, id: 'test-object' }]
    ]);

    condition.updateResult(latestDataTable, 'some-other-object', true);
    expect(condition.result).toBe(false);
  });
});
