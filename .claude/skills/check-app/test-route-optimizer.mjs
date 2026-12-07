import test from 'node:test';
import assert from 'node:assert/strict';
import {
  optimizeWalkingStopOrder,
  readValhallaCostMatrix,
  solveOpenPathFromMatrix,
} from '../../../routing.js';

const places = [
  { id: 'A', lat: 55.751, lon: 37.61 },
  { id: 'B', lat: 55.752, lon: 37.62 },
  { id: 'C', lat: 55.753, lon: 37.63 },
];

test('Held–Karp selects the minimum open path from a fixed origin', () => {
  const matrix = [
    [0, 1, 2, 9],
    [5, 0, 8, 2],
    [5, 2, 0, 1],
    [5, 2, 8, 0],
  ];
  assert.deepEqual(solveOpenPathFromMatrix(matrix), [2, 3, 1]);
});

test('the path does not add an unnecessary return to the origin', () => {
  const matrix = [
    [0, 2, 3],
    [100, 0, 1],
    [100, 1, 0],
  ];
  assert.deepEqual(solveOpenPathFromMatrix(matrix), [1, 2]);
});

test('unreachable links are not treated as zero-cost links', () => {
  const matrix = [
    [0, null, 3],
    [null, 0, 1],
    [2, 1, 0],
  ];
  assert.deepEqual(solveOpenPathFromMatrix(matrix), [2, 1]);
  assert.equal(solveOpenPathFromMatrix([[0, null], [null, 0]]), null);
});

test('Valhalla concise matrix parses durations and keeps null routes unreachable', () => {
  const matrix = readValhallaCostMatrix({
    sources_to_targets: {
      durations: [[0, 11], [null, 0]],
      distances: [[0, 120], [null, 0]],
    },
  }, 2);
  assert.equal(matrix[0][1], 11);
  assert.equal(matrix[1][0], Infinity);
});

test('optimizer requests a pedestrian matrix and returns stop IDs in optimal order', async () => {
  const previousFetch = globalThis.fetch;
  let requestedBody;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.match(url.pathname, /sources_to_targets$/);
    requestedBody = JSON.parse(url.searchParams.get('json'));
    return new Response(JSON.stringify({
      sources_to_targets: {
        durations: [
          [0, 10, 2, 9],
          [3, 0, 8, 2],
          [4, 2, 0, 1],
          [4, 2, 8, 0],
        ],
        distances: [
          [0, 100, 20, 90],
          [30, 0, 80, 20],
          [40, 20, 0, 10],
          [40, 20, 80, 0],
        ],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await optimizeWalkingStopOrder({ lat: 55.75, lon: 37.60 }, places);
    assert.deepEqual(result.ids, ['B', 'C', 'A']);
    assert.equal(result.method, 'pedestrian-time');
    assert.equal(requestedBody.costing, 'pedestrian');
    assert.equal(requestedBody.sources.length, 4);
    assert.equal(requestedBody.targets.length, 4);
    for (const location of [...requestedBody.sources, ...requestedBody.targets]) {
      assert.equal(location.preferred_side, "same", "route order costs should use the same-side approach as route geometry");
      assert.equal(location.radius, 40);
      assert.equal(location.street_side_tolerance, 2);
      assert.equal(location.node_snap_tolerance, 2);
    }
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('matrix failure falls back to exact straight-line ordering with a warning', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    const result = await optimizeWalkingStopOrder({ lat: 55.751, lon: 37.61 }, places.slice(0, 2));
    assert.equal(result.method, 'straight-line');
    assert.equal(result.ids.length, 2);
    assert.ok(result.warning);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('optimizer supports a single selected destination and rejects more than nine', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    sources_to_targets: { durations: [[0, 5], [4, 0]], distances: [[0, 20], [15, 0]] },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const result = await optimizeWalkingStopOrder({ lat: 55.75, lon: 37.60 }, [places[0]]);
    assert.deepEqual(result.ids, ['A']);
    await assert.rejects(
      optimizeWalkingStopOrder({ lat: 55.75, lon: 37.60 }, Array.from({ length: 10 }, (_, i) => ({ ...places[0], id: `p${i}` }))),
      /не более девяти/i,
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});
