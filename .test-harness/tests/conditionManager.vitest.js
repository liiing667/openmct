import ConditionManager from '../../src/plugins/condition/ConditionManager.js';
import { TRIGGER } from '../../src/plugins/condition/utils/constants.js';

const telemetryObject = {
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

function buildDomainObject() {
  return {
    identifier: { namespace: '', key: 'condition-set' },
    type: 'conditionSet',
    configuration: {
      shouldFetchHistorical: false,
      conditionTestData: [],
      conditionCollection: [
        {
          id: 'condition-1',
          configuration: {
            name: 'First',
            output: 'first-output',
            trigger: TRIGGER.ALL,
            criteria: [
              {
                id: 'criterion-1',
                telemetry: { namespace: '', key: 'test-object' },
                operation: 'equalTo',
                input: ['5'],
                metadata: 'value'
              }
            ]
          },
          summary: ''
        },
        {
          isDefault: true,
          id: 'default-1',
          configuration: {
            name: 'Default',
            output: 'Default',
            trigger: TRIGGER.ALL,
            criteria: []
          },
          summary: ''
        }
      ]
    }
  };
}

function buildOpenmct() {
  const compositionHandlers = {};

  return {
    objects: {
      makeKeyString: (id) => id.key,
      areIdsEqual: (a, b) => a?.key === b?.key,
      mutate: vi.fn(),
      get: vi.fn().mockResolvedValue(telemetryObject)
    },
    composition: {
      get: () => ({
        on: (event, cb) => {
          compositionHandlers[event] = cb;
        },
        off: () => {},
        load: () => Promise.resolve([])
      })
    },
    telemetry: {
      getMetadata: () => ({
        ...telemetryObject.telemetry,
        values: () => telemetryObject.telemetry.valueMetadatas
      }),
      getValueFormatter: () => ({ parse: (v) => v }),
      requestCollection: () => ({
        on: () => {},
        load: () => {},
        destroy: () => {}
      }),
      isStale: () => Promise.resolve(undefined),
      subscribeToStaleness: () => () => {},
      request: () => Promise.resolve([])
    },
    time: {
      getTimeSystem: () => ({ key: 'utc' }),
      getAllTimeSystems: () => [{ key: 'utc' }],
      getBounds: () => ({ start: 0, end: Number.MAX_SAFE_INTEGER }),
      on: () => () => {},
      off: () => {}
    }
  };
}

describe('ConditionManager update lifecycle', () => {
  let openmct;
  let domainObject;
  let manager;

  beforeEach(() => {
    openmct = buildOpenmct();
    domainObject = buildDomainObject();
    manager = new ConditionManager(domainObject, openmct);
    manager.telemetryObjects = { 'test-object': telemetryObject };
    manager.updateConditionTelemetryObjects();
  });

  afterEach(() => {
    manager.destroy();
  });

  it('applies a valid condition update and persists it', () => {
    const updated = JSON.parse(JSON.stringify(domainObject.configuration.conditionCollection[0]));
    updated.configuration.trigger = TRIGGER.ANY;
    updated.configuration.criteria[0].input = ['9'];

    manager.updateCondition(updated);

    const live = manager.findConditionById('condition-1');
    expect(live.trigger).toBe(TRIGGER.ANY);
    expect(live.criteria[0].input).toEqual(['9']);
    expect(openmct.objects.mutate).toHaveBeenCalled();
    expect(domainObject.configuration.conditionCollection[0]).toBe(updated);
  });

  it('retains the last usable rule when applying an invalid draft fails', () => {
    const originalTrigger = manager.findConditionById('condition-1').trigger;
    const originalOperation = manager.findConditionById('condition-1').criteria[0].operation;

    const brokenDraft = {
      id: 'condition-1',
      configuration: {
        name: 'Broken',
        output: 'broken',
        trigger: TRIGGER.ANY
        // criteria intentionally missing -> invalid
      }
    };

    expect(() => manager.updateCondition(brokenDraft)).not.toThrow();

    const live = manager.findConditionById('condition-1');
    expect(live.trigger).toBe(originalTrigger);
    expect(live.criteria[0].operation).toBe(originalOperation);
    // the broken draft must not have replaced the persisted configuration
    expect(domainObject.configuration.conditionCollection[0].configuration.name).toBe('First');
  });

  it('restores the running rule if condition.update throws mid-apply', () => {
    const live = manager.findConditionById('condition-1');
    const originalOperation = live.criteria[0].operation;
    const spy = vi.spyOn(live, 'update').mockImplementation(() => {
      throw new Error('boom');
    });

    const draft = JSON.parse(JSON.stringify(domainObject.configuration.conditionCollection[0]));
    draft.configuration.criteria[0].operation = 'lessThan';

    expect(() => manager.updateCondition(draft)).not.toThrow();
    expect(spy).toHaveBeenCalled();
    expect(manager.findConditionById('condition-1').criteria[0].operation).toBe(
      originalOperation
    );
  });

  it('recomputes results against already-seen data after an edit (preview then apply)', () => {
    manager.telemetryReceived(telemetryObject, [{ value: 5, utc: 1 }]);
    expect(manager.findConditionById('condition-1').result).toBe(true);

    const updated = JSON.parse(JSON.stringify(domainObject.configuration.conditionCollection[0]));
    updated.configuration.criteria[0].input = ['50'];
    manager.updateCondition(updated);

    // no new telemetry needed; the existing datum is re-evaluated with the new rule
    expect(manager.findConditionById('condition-1').result).toBe(false);
  });

  it('re-evaluates applied test data immediately without waiting for new telemetry', () => {
    const preview = {
      applied: true,
      conditionTestInputs: [
        {
          telemetry: telemetryObject.identifier,
          metadata: 'value',
          source: 'value',
          value: '5'
        }
      ]
    };

    manager.updateTestData(preview);
    expect(manager.findConditionById('condition-1').result).toBe(true);
  });

  it('keeps the previous staleness rule when an edit of a staleness criterion fails', () => {
    const stalenessDefinition = buildDomainObject();
    stalenessDefinition.configuration.conditionCollection[0].configuration.criteria = [
      {
        id: 'staleness-criterion',
        telemetry: { namespace: '', key: 'test-object' },
        operation: 'isStale.new',
        input: [],
        metadata: 'dataReceived'
      }
    ];

    const stalenessManager = new ConditionManager(stalenessDefinition, openmct);
    stalenessManager.telemetryObjects = { 'test-object': telemetryObject };
    stalenessManager.updateConditionTelemetryObjects();

    const live = stalenessManager.findConditionById('condition-1');
    expect(live.criteria[0].isStalenessCheck()).toBe(true);

    const brokenDraft = {
      id: 'condition-1',
      configuration: {
        name: 'Broken staleness edit',
        output: 'broken',
        trigger: TRIGGER.ALL
        // no criteria -> invalid, must be rejected
      }
    };

    stalenessManager.updateCondition(brokenDraft);

    const restored = stalenessManager.findConditionById('condition-1');
    expect(restored.criteria).toHaveLength(1);
    expect(restored.criteria[0].isStalenessCheck()).toBe(true);
    expect(
      stalenessDefinition.configuration.conditionCollection[0].configuration.name
    ).toBe('First');

    stalenessManager.destroy();
  });
});
