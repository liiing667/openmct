import AllTelemetryCriterion from '../../src/plugins/condition/criterion/AllTelemetryCriterion.js';

const objects = {
  alpha: {
    identifier: { namespace: '', key: 'alpha' },
    type: 'test-object',
    name: 'Alpha',
    telemetry: {
      valueMetadatas: [
        { key: 'value', source: 'value', name: 'Value' },
        { key: 'utc', source: 'utc', name: 'Time', format: 'utc', hints: { domain: 1 } }
      ]
    }
  },
  beta: {
    identifier: { namespace: '', key: 'beta' },
    type: 'test-object',
    name: 'Beta',
    telemetry: {
      valueMetadatas: [
        { key: 'value', source: 'value', name: 'Value' },
        { key: 'utc', source: 'utc', name: 'Time', format: 'utc', hints: { domain: 1 } }
      ]
    }
  }
};

function buildOpenmct() {
  return {
    objects: {
      makeKeyString: (id) => id.key,
      areIdsEqual: (a, b) => a?.key === b?.key
    },
    telemetry: {
      getMetadata: (obj) => obj.telemetry,
      getValueFormatter: () => ({ parse: (v) => v }),
      request: () => Promise.resolve([]),
      isStale: () => Promise.resolve(undefined),
      subscribeToStaleness: () => () => {}
    },
    time: {
      getTimeSystem: () => ({ key: 'utc' }),
      getAllTimeSystems: () => [{ key: 'utc' }],
      getContextForView: () => ({}),
      on: () => () => {},
      off: () => {}
    }
  };
}

function buildDefinition(telemetry = 'all') {
  return {
    id: 'all-criterion',
    telemetry,
    operation: 'greaterThan',
    input: ['0'],
    metadata: 'value',
    telemetryObjects: { ...objects }
  };
}

describe('AllTelemetryCriterion unknown semantics', () => {
  let openmct;

  beforeEach(() => {
    openmct = buildOpenmct();
  });

  it('leaves every endpoint unknown when no data has been received', () => {
    const criterion = new AllTelemetryCriterion(buildDefinition(), openmct);
    criterion.updateResult(new Map(), objects);
    expect(criterion.telemetryDataCache.alpha).toBeUndefined();
    expect(criterion.telemetryDataCache.beta).toBeUndefined();
    expect(criterion.result).toBeUndefined();
  });

  it('evaluates all/any correctly from a mix of known and unknown endpoints', () => {
    const all = new AllTelemetryCriterion(buildDefinition('all'), openmct);
    all.updateResult(new Map([['alpha', { value: 5, utc: 1, id: 'alpha' }]]), objects);
    // beta unknown -> "all" cannot yet be confirmed
    expect(all.result).toBeUndefined();

    const any = new AllTelemetryCriterion(buildDefinition('any'), openmct);
    any.updateResult(new Map([['alpha', { value: 5, utc: 1, id: 'alpha' }]]), objects);
    // alpha already matches -> "any" is definitively true despite beta unknown
    expect(any.result).toBe(true);
  });

  it('produces an unknown LAD result when no endpoint has data', async () => {
    const criterion = new AllTelemetryCriterion(buildDefinition(), openmct);
    const response = await criterion.requestLAD(objects, {});
    expect(response.data.result).toBeUndefined();
  });

  it('destroys age timers without throwing (regression: clear was never invoked)', () => {
    const definition = buildDefinition();
    definition.operation = 'isStale';
    definition.input = ['1'];
    definition.metadata = 'dataReceived';
    const criterion = new AllTelemetryCriterion(definition, openmct);
    criterion.ageCheck = { alpha: { clear: vi.fn() } };

    expect(() => criterion.destroy()).not.toThrow();
    expect(criterion.ageCheck).toBeUndefined();
  });
});
