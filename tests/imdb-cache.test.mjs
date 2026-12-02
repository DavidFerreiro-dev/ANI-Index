import assert from "node:assert/strict";
import { test } from "node:test";

import { getBackendImdbRatings } from "../netlify/functions/lib/imdb.mjs";

test("backend IMDb ratings refresh after the 24-hour memory cache expires", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let now = originalNow();
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return new Response(JSON.stringify({ tt0000001: [7.5, 1200] }), { status: 200 });
  };
  Date.now = () => now;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  });

  await getBackendImdbRatings();
  now += 24 * 60 * 60 * 1000 + 1;
  await getBackendImdbRatings();

  assert.equal(requests, 2);
});
