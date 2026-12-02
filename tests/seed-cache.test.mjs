import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  getSeedProfiles,
  getSeedVersion,
  purgeStaleSeedCache
} from "../src/utils/actorCache.js";

const originalLocalStorage = globalThis.localStorage;

function createLocalStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

afterEach(() => {
  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;
});

test("seed readers support legacy arrays and versioned documents", () => {
  const profiles = [{ id: 1 }];
  const document = { seedVersion: "2026-12-01T04:00:00.000Z", profiles };

  assert.equal(getSeedProfiles(profiles), profiles);
  assert.equal(getSeedProfiles(document), profiles);
  assert.equal(getSeedVersion(document), document.seedVersion);
  assert.deepEqual(getSeedProfiles({ profiles: "invalid" }), []);
});

test("a newer actor seed purges only actor profile caches", () => {
  globalThis.localStorage = createLocalStorage({
    "ani_actor_seed_version": "old",
    "actor-merit-ranker:actor:1": "{}",
    "actor-merit-ranker:director:2": "{}",
    "ani_dynamic_seeds": "{}"
  });

  purgeStaleSeedCache("actor", "new");

  assert.equal(localStorage.getItem("actor-merit-ranker:actor:1"), null);
  assert.equal(localStorage.getItem("ani_dynamic_seeds"), null);
  assert.equal(localStorage.getItem("actor-merit-ranker:director:2"), "{}");
  assert.equal(localStorage.getItem("ani_actor_seed_version"), "new");
});
