const SPARQL_URL = "https://query.wikidata.org/sparql";
const USER_AGENT = "ANIIndexRanker/2.7 (https://github.com/DavidFerreiro-dev/ANI-Index)";
const MAX_CONCURRENT_SPARQL = 5;
let activeSparqlRequests = 0;
const sparqlQueue = [];

async function sparql(query, timeoutMs = 15000) {
  if (activeSparqlRequests >= MAX_CONCURRENT_SPARQL) {
    await new Promise((resolve) => sparqlQueue.push(resolve));
  } else {
    activeSparqlRequests++;
  }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(
          `${SPARQL_URL}?format=json&query=${encodeURIComponent(query)}`,
          {
            headers: {
              Accept: "application/sparql-results+json",
              "User-Agent": USER_AGENT
            },
            signal: controller.signal
          }
        );
        if (response.status === 429 || response.status >= 500) {
          const retryAfter = Number(response.headers.get("retry-after")) || 0;
          const waitMs = Math.max(Math.min(retryAfter * 1000, 10000), 1000 * Math.pow(2, attempt));
          if (attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
            continue;
          }
          throw new Error(`HTTP ${response.status}`);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!Array.isArray(data?.results?.bindings)) {
          throw new Error("Wikidata returned an invalid SPARQL response");
        }
        return { ok: true, bindings: data.results.bindings };
      } catch (error) {
        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * Math.pow(2, attempt)));
        } else {
          return { ok: false, bindings: [], error: error.name === "AbortError" ? "timeout" : error.message };
        }
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, bindings: [], error: "unavailable" };
  } finally {
    if (sparqlQueue.length) sparqlQueue.shift()();
    else activeSparqlRequests--;
  }
}

async function resolveWikidataByImdb(imdbId) {
  if (!imdbId) return null;
  const cleanId = String(imdbId).trim();
  if (!/^nm\d+$/i.test(cleanId)) return null;
  const res = await sparql(`SELECT ?person WHERE { ?person wdt:P345 "${cleanId}" . } LIMIT 1`, 10000);
  if (res.ok && res.bindings.length > 0) {
    return res.bindings[0].person?.value?.match(/Q\d+$/)?.[0] || null;
  }
  return null;
}

async function searchWikidataActor(name, birthDate) {
  if (!name) return null;
  const url = new URL("https://www.wikidata.org/w/api.php");
  url.searchParams.set("action", "wbsearchentities");
  url.searchParams.set("search", name);
  url.searchParams.set("language", "en");
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "10");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    let data;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await fetch(url, {
          headers: { "User-Agent": USER_AGENT },
          signal: controller.signal
        });
        if (response.status === 429 || response.status >= 500) {
          if (attempt === 3) throw new Error(`Wikidata API HTTP ${response.status}`);
          const retryAfter = Number(response.headers.get("retry-after")) || 0;
          await new Promise((resolve) => setTimeout(resolve,
            Math.max(Math.min(retryAfter * 1000, 10000), 1000 * Math.pow(2, attempt))));
          continue;
        }
        if (!response.ok) throw new Error(`Wikidata API HTTP ${response.status}`);
        data = await response.json();
        break;
      } catch (error) {
        if (attempt === 3 || error.name === "AbortError") throw error;
        await new Promise((resolve) => setTimeout(resolve, 1000 * Math.pow(2, attempt)));
      }
    }
    const candidates = [];
    for (const candidate of data?.search || []) {
      const qid = candidate.id;
      if (!/^Q\d+$/.test(qid || "")) continue;
      const validation = await sparql(`SELECT ?birth ?occupation WHERE {
        OPTIONAL { wd:${qid} wdt:P569 ?birth }
        OPTIONAL { wd:${qid} wdt:P106 ?occupation }
      }`, 8000);
      if (!validation.ok) continue;
      // Q33999 = actor, Q10800557 = film actor, Q10798782 = television actor, Q2259451 = stage actor.
      const isActor = validation.bindings.some((row) =>
        /\/(Q33999|Q10800557|Q10798782|Q2259451)$/.test(row.occupation?.value || "")
      );
      const birth = validation.bindings.find((row) => row.birth)?.birth?.value;
      const exactBirth = birthDate && birth?.slice(0, 10) === birthDate;
      if (isActor && (!birthDate || !birth || exactBirth)) {
        candidates.push({ qid, exactBirth: Boolean(exactBirth) });
      }
    }
    candidates.sort((a, b) => Number(b.exactBirth) - Number(a.exactBirth));
    return candidates[0]?.qid || null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAwards(wikidataId, person = {}) {
  let qid = /^Q\d+$/.test(String(wikidataId || "")) ? String(wikidataId) : null;
  try {
    if (!qid && person.imdbId) {
      qid = await resolveWikidataByImdb(person.imdbId);
    }
    if (!qid) {
      qid = await searchWikidataActor(person.name, person.birth);
    }
  } catch (error) {
    return {
      available: false,
      status: "unavailable",
      wikidataId: null,
      awards: [],
      error: error.name === "AbortError" ? "timeout" : error.message
    };
  }
  if (!qid) return { available: false, status: "unavailable", wikidataId: null, awards: [] };

  // Keep the award statement, work link and IMDb work ID together for reliable role promotion.
  const [directP166, directP1411, inverseP1346] = await Promise.all([
    sparql(`SELECT ?award ?awardLabel ?resolvedYear ?work ?workLabel ?workImdbId WHERE {
      wd:${qid} p:P166 ?statement . ?statement ps:P166 ?award .
      OPTIONAL { ?statement pq:P585 ?date . BIND(YEAR(?date) AS ?year) }
      OPTIONAL { ?statement pq:P805 ?edition . OPTIONAL { ?edition wdt:P585 ?editionDate } }
      BIND(COALESCE(?year, YEAR(?editionDate)) AS ?resolvedYear)
      OPTIONAL { ?statement pq:P1686 ?work . OPTIONAL { ?work wdt:P345 ?workImdbId } }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,es". }
    }`),
    sparql(`SELECT ?award ?awardLabel ?resolvedYear ?work ?workLabel ?workImdbId WHERE {
      wd:${qid} p:P1411 ?statement . ?statement ps:P1411 ?award .
      OPTIONAL { ?statement pq:P585 ?date . BIND(YEAR(?date) AS ?year) }
      OPTIONAL { ?statement pq:P805 ?edition . OPTIONAL { ?edition wdt:P585 ?editionDate } }
      BIND(COALESCE(?year, YEAR(?editionDate)) AS ?resolvedYear)
      OPTIONAL { ?statement pq:P1686 ?work . OPTIONAL { ?work wdt:P345 ?workImdbId } }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,es". }
    }`),
    sparql(`SELECT ?award ?awardLabel ?resolvedYear ?work ?workLabel ?workImdbId WHERE {
      ?award wdt:P1346 wd:${qid} .
      OPTIONAL { ?award wdt:P585 ?date . BIND(YEAR(?date) AS ?year) }
      OPTIONAL { ?award wdt:P805 ?edition . OPTIONAL { ?edition wdt:P585 ?editionDate } }
      BIND(COALESCE(?year, YEAR(?editionDate)) AS ?resolvedYear)
      OPTIONAL { ?award wdt:P1686 ?work . OPTIONAL { ?work wdt:P345 ?workImdbId } }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,es". }
    }`)
  ]);

  // Critical: if primary queries (P166 or P1411) failed, NEVER cache 0 awards — mark unavailable
  if (!directP166.ok || !directP1411.ok) {
    return { available: false, status: "unavailable", wikidataId: qid, awards: [] };
  }

  const mapBinding = (row, kind) => {
    const awardQid = row.award?.value?.match(/Q\d+$/)?.[0] || "";
    return {
      label: row.awardLabel?.value || awardQid,
      kind,
      year: row.resolvedYear?.value || "",
      work: row.workLabel?.value || "",
      awardQid,
      workQid: row.work?.value?.match(/Q\d+$/)?.[0] || "",
      work_imdb_id: row.workImdbId?.value || ""
    };
  };

  const awards = [
    ...directP166.bindings.map((row) => mapBinding(row, "won")),
    ...directP1411.bindings.map((row) => mapBinding(row, "nominated")),
    ...(inverseP1346.ok ? inverseP1346.bindings.map((row) => mapBinding(row, "won")) : [])
  ].filter((award) => award.label);

  return { available: true, status: "available", wikidataId: qid, awards };
}
