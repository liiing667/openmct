/*****************************************************************************
 * Open MCT, Copyright (c) 2014-2024, United States Government
 * as represented by the Administrator of the National Aeronautics and Space
 * Administration. All rights reserved.
 *
 * Open MCT is licensed under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 * http://www.apache.org/licenses/LICENSE-2.0.
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
 * WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the
 * License for the specific language governing permissions and limitations
 * under the License.
 *
 * Open MCT includes source code licensed under additional open source
 * licenses. See the Open Source Licenses file (LICENSES.md) included with
 * this source code distribution or the Licensing information page available
 * at runtime from the About dialog for additional information.
 *****************************************************************************/

import MissingDependencyError from './MissingDependencyError.js';
import ObjectGraphMigration from './objectGraphMigration.js';

describe('The object graph migration', () => {
  const openmct = {
    objects: {
      makeKeyString: (identifier) =>
        !identifier.namespace ? identifier.key : `${identifier.namespace}:${identifier.key}`,
      parseKeyString: (keyString) => {
        const index = keyString.indexOf(':');
        if (index === -1) {
          return { namespace: '', key: keyString };
        }

        return { namespace: keyString.slice(0, index), key: keyString.slice(index + 1) };
      }
    }
  };

  it('rewrites identifiers, composition and location but not ordinary string content', () => {
    const idMap = { 'old-1': 'ns:new-1', 'old-2': 'ns:new-2' };
    const graph = {
      'old-1': {
        identifier: { namespace: '', key: 'old-1' },
        name: 'old-1',
        composition: [{ namespace: '', key: 'old-2' }],
        configuration: { description: 'see old-1 and old-2 in prose' },
        location: 'mine'
      },
      'old-2': {
        identifier: { namespace: '', key: 'old-2' },
        name: 'Child old-1',
        composition: [],
        location: 'old-1'
      }
    };

    const migration = new ObjectGraphMigration(openmct, idMap, ['']);
    const migrated = migration.migrateGraph(graph);

    expect(Object.keys(migrated).sort()).toEqual(['ns:new-1', 'ns:new-2']);
    expect(migrated['ns:new-1'].name).toBe('old-1');
    expect(migrated['ns:new-1'].configuration.description).toBe(
      'see old-1 and old-2 in prose'
    );
    expect(migrated['ns:new-1'].composition).toEqual([{ namespace: 'ns', key: 'new-2' }]);
    expect(migrated['ns:new-2'].location).toBe('ns:new-1');
    expect(migration.missingReferences.length).toBe(0);
  });

  it('preserves conditional object style identifiers', () => {
    const idMap = { parent: 'ns:p1', conditions: 'ns:c1' };
    const graph = {
      parent: {
        identifier: { namespace: '', key: 'parent' },
        composition: [],
        location: 'mine',
        configuration: {
          objectStyles: {
            conditionSetIdentifier: { namespace: '', key: 'conditions' },
            item: { conditionSetIdentifier: { namespace: '', key: 'conditions' } }
          }
        }
      },
      conditions: {
        identifier: { namespace: '', key: 'conditions' },
        composition: [],
        location: 'parent'
      }
    };

    const migration = new ObjectGraphMigration(openmct, idMap, ['']);
    const migrated = migration.migrateGraph(graph);

    expect(migrated['ns:p1'].configuration.objectStyles.conditionSetIdentifier).toEqual({
      namespace: 'ns',
      key: 'c1'
    });
    expect(
      migrated['ns:p1'].configuration.objectStyles.item.conditionSetIdentifier
    ).toEqual({ namespace: 'ns', key: 'c1' });
  });

  it('records missing internal dependencies and throws on assertion', () => {
    const idMap = { parent: 'ns:p1' };
    const graph = {
      parent: {
        identifier: { namespace: '', key: 'parent' },
        composition: [{ namespace: '', key: 'ghost' }],
        location: 'mine'
      }
    };

    const migration = new ObjectGraphMigration(openmct, idMap, ['']);
    const migrated = migration.migrateGraph(graph);

    expect(migrated['ns:p1'].composition).toEqual([{ namespace: '', key: 'ghost' }]);
    expect(migration.missingReferences[0].identifier).toBe('ghost');
    expect(() => migration.assertNoMissingReferences()).toThrowError(MissingDependencyError);
  });

  it('treats external namespace links and well-known roots as preserved links', () => {
    const idMap = { 'local:root': 'ns:r1' };
    const graph = {
      'local:root': {
        identifier: { namespace: 'local', key: 'root' },
        composition: [{ namespace: 'remote', key: 'telemetry' }],
        location: 'mine'
      }
    };

    const migration = new ObjectGraphMigration(openmct, idMap, ['local', '']);
    const migrated = migration.migrateGraph(graph);

    expect(migrated['ns:r1'].composition).toEqual([
      { namespace: 'remote', key: 'telemetry' }
    ]);
    expect(() => migration.assertNoMissingReferences()).not.toThrow();
  });

  it('converges shared references onto a single migrated identifier', () => {
    const idMap = { a: 'ns:a1', b: 'ns:b1', shared: 'ns:s1' };
    const graph = {
      a: {
        identifier: { namespace: '', key: 'a' },
        composition: [{ namespace: '', key: 'shared' }],
        location: 'mine'
      },
      b: {
        identifier: { namespace: '', key: 'b' },
        composition: [{ namespace: '', key: 'shared' }],
        location: 'mine'
      },
      shared: {
        identifier: { namespace: '', key: 'shared' },
        composition: [],
        location: 'a'
      }
    };

    const migrated = new ObjectGraphMigration(openmct, idMap, ['']).migrateGraph(graph);

    expect(migrated['ns:a1'].composition).toEqual([{ namespace: 'ns', key: 's1' }]);
    expect(migrated['ns:b1'].composition).toEqual([{ namespace: 'ns', key: 's1' }]);
  });
});
