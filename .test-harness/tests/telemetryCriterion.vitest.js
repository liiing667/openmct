import TelemetryCriterion from '../../src/plugins/condition/criterion/TelemetryCriterion.js';

function buildOpenmct() {
  const timeListeners = {};

  return {
    objects: {
      makeKeyString: (id) => id.key
    },
    telemetry: {
      isTelemetryObject: () => true,
      subscribe: () => () => {},
      getMetadata: () => ({
        valueMetadatas: [
          { key: 'value', source: 'value', name: 'Value' },
          { key: 'utc', source: 'utc', name: 'Time', format: 'utc', hints: { domain: 1 } }
        ]
      }),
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
      on: (event, cb) => {
        timeListeners[event] = cb;

        return () => {};
      },
      off: () => {}
    },
    _timeListeners: timeListeners
  };
}

function buildDefinition(overrides = {}) {
  return {
    id: 'criterion-1',
    telemetry: { namespace: '', key: 'test-object' },
    operation: 'equalTo',
    input: ['5'],
    metadata: 'value',
    telemetryObjects: {
      'test-object': {
        identifier: { namespace: '', key: 'test-object' },
        name: 'Test Object',
        type: 'test-object'
      }
    },
    ...overrides
  };
}

describe('TelemetryCriterion tri-state lifecycle', () => {
  let openmct;

  beforeEach(() => {
    openmct = buildOpenmct();
  });

  it('starts unknown before any telemetry is received', () => {
    const criterion = new TelemetryCriterion(buildDefinition(), openmct);
    expect(criterion.result).toBeUndefined();
  });

  it('evaluates to a definite boolean once data arrives', () => {
    const criterion = new TelemetryCriterion(buildDefinition(), openmct);
    criterion.updateResult({ value: 5, utc: 1, id: 'test-object' }, 'utc');
    expect(criterion.result).toBe(true);

    criterion.updateResult({ value: 9, utc: 2, id: 'test-object' }, 'utc');
    expect(criterion.result).toBe(false);
  });

  it('keeps an unknown result instead of false when there is no datum', () => {
    const criterion = new TelemetryCriterion(buildDefinition(), openmct);
    criterion.updateResult(undefined, 'utc');
    expect(criterion.result).toBeUndefined();
  });

  it('reports an unknown LAD result when the request returns no data', async () => {
    const criterion = new TelemetryCriterion(buildDefinition(), openmct);
    const response = await criterion.requestLAD(openmct.telemetryObjects ?? {}, {});
    expect(response.data.result).toBeUndefined();
  });

  it('clears its age timer and staleness subscription on destroy', () => {
    const definition = buildDefinition({
      operation: 'isStale',
      input: ['1'],
      metadata: 'dataReceived'
    });
    const criterion = new TelemetryCriterion(definition, openmct);
    criterion.ageCheck = { cleared: false, clear() {
      this.cleared = true;
    } };

    expect(() => criterion.destroy()).not.toThrow();
    expect(criterion.ageCheck).toBeUndefined();
  });

  it('does not throw when destroyed without an age check or staleness subscription', () => {
    const criterion = new TelemetryCriterion(buildDefinition(), openmct);
    expect(() => criterion.destroy()).not.toThrow();
  });
});
