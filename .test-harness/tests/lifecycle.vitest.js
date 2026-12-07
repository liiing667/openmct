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
    ],
    values() {
      return this.valueMetadatas;
    }
  }
};

function buildOpenmct() {
  return {
    objects: {
      makeKeyString: (id) => id.key,
      areIdsEqual: (a, b) => a?.key === b?.key,
      mutate: vi.fn(),
      get: vi.fn().mockResolvedValue(telemetryObject)
    },
    composition: {
      get: () => ({
        on() {},
        off() {},
        load: () => Promise.resolve([])
      })
    },
    telemetry: {
      getMetadata: (obj) => obj.telemetry,
      getValueFormatter: () => ({ parse: (v) => v }),
      requestCollection: () => ({ on() {}, load() {}, destroy() {} }),
      isStale: () => Promise.resolve(undefined),
      subscribeToStaleness: () => () => {},
      request: () => Promise.resolve([])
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

function buildDomainObject(trigger) {
  return {
    identifier: { namespace: '', key: 'condition-set' },
    type: 'conditionSet',
    configuration: {
      shouldFetchHistorical: false,
      conditionTestData: [],
      conditionCollection: [
        {
          id: 'not-condition',
          configuration: {
            name: 'NOT condition',
            output: 'not-matched',
            trigger,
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
          id: 'default-condition',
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

describe('condition rule runtime and editing lifecycle', () => {
  let openmct;

  beforeEach(() => {
    openmct = buildOpenmct();
  });

  it('keeps NOT unknown on missing data and resolves once data arrives', () => {
    const manager = new ConditionManager(buildDomainObject(TRIGGER.NOT), openmct);
    manager.telemetryObjects = { 'test-object': telemetryObject };
    manager.updateConditionTelemetryObjects();

    const notCondition = manager.findConditionById('not-condition');
    expect(notCondition.result).toBeUndefined();
    // the NOT rule must not win while its only criterion is still unknown
    expect(manager.getCurrentCondition().id).toBe('default-condition');

    // data arrives and does not satisfy the underlying criterion
    manager.telemetryReceived(telemetryObject, [{ value: 9, utc: 1 }]);
    expect(notCondition.result).toBe(true);
    expect(manager.getCurrentCondition().id).toBe('not-condition');

    // new data satisfies the criterion, so NOT no longer matches
    manager.telemetryReceived(telemetryObject, [{ value: 5, utc: 2 }]);
    expect(notCondition.result).toBe(false);
    expect(manager.getCurrentCondition().id).toBe('default-condition');

    manager.destroy();
  });

  it('supports any/all and combined triggers with the same tri-state semantics', () => {
    const manager = new ConditionManager(buildDomainObject(TRIGGER.ALL), openmct);
    manager.telemetryObjects = { 'test-object': telemetryObject };
    manager.updateConditionTelemetryObjects();

    const allCondition = manager.findConditionById('not-condition');
    expect(allCondition.result).toBeUndefined();

    manager.telemetryReceived(telemetryObject, [{ value: 5, utc: 1 }]);
    expect(allCondition.result).toBe(true);

    const anyManager = new ConditionManager(buildDomainObject(TRIGGER.ANY), openmct);
    anyManager.telemetryObjects = { 'test-object': telemetryObject };
    anyManager.updateConditionTelemetryObjects();
    expect(anyManager.findConditionById('not-condition').result).toBeUndefined();
    anyManager.telemetryReceived(telemetryObject, [{ value: 9, utc: 1 }]);
    expect(anyManager.findConditionById('not-condition').result).toBe(false);
    anyManager.telemetryReceived(telemetryObject, [{ value: 5, utc: 2 }]);
    expect(anyManager.findConditionById('not-condition').result).toBe(true);

    manager.destroy();
    anyManager.destroy();
  });

  it('edits a staleness criterion, then recovers the previous rule after a failed apply', () => {
    const domainObject = buildDomainObject(TRIGGER.ALL);
    domainObject.configuration.conditionCollection[0].configuration.criteria = [
      {
        id: 'staleness-criterion',
        telemetry: { namespace: '', key: 'test-object' },
        operation: 'isStale.new',
        input: [],
        metadata: 'dataReceived'
      }
    ];

    const manager = new ConditionManager(domainObject, openmct);
    manager.telemetryObjects = { 'test-object': telemetryObject };
    manager.updateConditionTelemetryObjects();

    const stalenessCriterion = manager.findConditionById('not-condition').criteria[0];
    expect(stalenessCriterion.isStalenessCheck()).toBe(true);

    // a valid edit to the staleness criterion applies cleanly
    const validEdit = JSON.parse(
      JSON.stringify(domainObject.configuration.conditionCollection[0])
    );
    validEdit.configuration.name = 'Edited staleness rule';
    manager.updateCondition(validEdit);
    expect(
      manager.findConditionById('not-condition').criteria[0].isStalenessCheck()
    ).toBe(true);
    expect(domainObject.configuration.conditionCollection[0].configuration.name).toBe(
      'Edited staleness rule'
    );

    // a failed apply must retain the last usable rule and its live listeners
    const failedDraft = {
      id: 'not-condition',
      configuration: { name: 'Broken', output: 'x', trigger: TRIGGER.ALL }
    };
    manager.updateCondition(failedDraft);

    const restored = manager.findConditionById('not-condition');
    // the failed draft never replaced the persisted last-known-good definition
    expect(restored.configuration.name).toBe('NOT condition');
    expect(restored.criteria).toHaveLength(1);
    expect(restored.criteria[0].isStalenessCheck()).toBe(true);
    expect(
      domainObject.configuration.conditionCollection[0].configuration.criteria[0].operation
    ).toBe('isStale.new');

    manager.destroy();
  });

  it('keeps the persisted configuration aligned with the running rule across a save/reload cycle', () => {
    const domainObject = buildDomainObject(TRIGGER.NOT);
    const manager = new ConditionManager(domainObject, openmct);
    manager.telemetryObjects = { 'test-object': telemetryObject };
    manager.updateConditionTelemetryObjects();

    manager.telemetryReceived(telemetryObject, [{ value: 9, utc: 1 }]);
    const persistedBeforeReload = JSON.parse(
      JSON.stringify(domainObject.configuration.conditionCollection)
    );

    // simulate reopening: a brand new manager from the persisted domain object
    const reloadedManager = new ConditionManager(domainObject, openmct);
    reloadedManager.telemetryObjects = { 'test-object': telemetryObject };
    reloadedManager.updateConditionTelemetryObjects();
    reloadedManager.telemetryReceived(telemetryObject, [{ value: 9, utc: 1 }]);

    expect(
      domainObject.configuration.conditionCollection.map((c) => c.id)
    ).toEqual(persistedBeforeReload.map((c) => c.id));
    expect(reloadedManager.findConditionById('not-condition').trigger).toBe(TRIGGER.NOT);
    expect(reloadedManager.findConditionById('not-condition').result).toBe(true);
    expect(reloadedManager.getCurrentCondition().id).toBe('not-condition');

    manager.destroy();
    reloadedManager.destroy();
  });
});
