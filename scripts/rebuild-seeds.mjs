import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

import { buildActor } from "../netlify/functions/lib/actor.mjs";
import { SCORING_CONFIG } from "../netlify/functions/lib/scoring-config.mjs";
import { buildDirector, DIRECTOR_SCORING_VERSION } from "../netlify/functions/lib/director.mjs";

dotenv.config({
  path: path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../.env"
  )
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const actorsPath = path.resolve(__dirname, "../public/seed-actors.json");
const directorsPath = path.resolve(__dirname, "../public/seed-directors.json");
const PROFILE_CONCURRENCY = 2;
const PROFILE_PAUSE_MS = 500;
const MIN_PROFILE_RATIO = 0.9;
const forceFull = process.argv.includes("--force-full");

if (!process.env.TMDB_API_KEY) {
  console.error("TMDB_API_KEY is required to rebuild the seeds.");
  process.exit(1);
}

const probeUrl = new URL("https://api.themoviedb.org/3/person/525");
const probeHeaders = {};
if (process.env.TMDB_API_KEY.split(".").length === 3) {
  probeHeaders.Authorization = `Bearer ${process.env.TMDB_API_KEY}`;
} else {
  probeUrl.searchParams.set("api_key", process.env.TMDB_API_KEY);
}
const probe = await fetch(probeUrl, { headers: probeHeaders });
if (!probe.ok) {
  console.error(`TMDb authentication failed (${probe.status}). Use a valid API key or Bearer token in .env.`);
  process.exit(1);
}

async function mapWithConcurrency(items, limit, mapper) {
  const output = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index++;
      output[current] = await mapper(items[current], current);
      if (index < items.length) {
        await new Promise((resolve) => setTimeout(resolve, PROFILE_PAUSE_MS));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return output;
}

async function retry(fn, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const message = String(err?.message || err);
      if (/TMDb request failed: (?!429\b)(4\d\d)\b/i.test(message) || attempt === retries) throw err;
      const backoff = 1000 * (2 ** attempt);
      await new Promise((resolve) => setTimeout(resolve, backoff + Math.random() * 250));
    }
  }
}

function isCacheableProfile(profile, type) {
  const hasWorks = Number(profile?.valid_work_count) > 0;
  const hasCredits = type === "actor"
    ? Array.isArray(profile?.works) && profile.works.length > 0
    : Array.isArray(profile?.leads) && profile.leads.length > 0;
  return Boolean(profile?.profile &&
    hasWorks &&
    hasCredits &&
    Number.isFinite(Number(profile.score)) &&
    profile.pillars &&
    profile.awards_available !== false &&
    profile.awards_status !== "unavailable" &&
    profile.awards?.available !== false &&
    profile.awards?.status !== "unavailable");
}

function requireCacheableProfile(profile, type) {
  if (!isCacheableProfile(profile, type)) {
    throw new Error(`${type} profile is incomplete or has unavailable source data`);
  }
  return profile;
}

function readSeedProfiles(document, type, requireCacheable = true) {
  const profiles = Array.isArray(document) ? document : document?.profiles;
  if (!Array.isArray(profiles) || profiles.length === 0) {
    throw new Error(`The existing ${type} seed is empty or invalid`);
  }
  const ids = new Set();
  return profiles.map((profile) => {
    if (!profile || typeof profile !== "object") {
      throw new Error(`The existing ${type} seed contains an invalid profile`);
    }
    if (requireCacheable) requireCacheableProfile(profile, type);
    if (!Number.isInteger(Number(profile?.id)) || Number(profile.id) < 1 || ids.has(Number(profile.id))) {
      throw new Error(`The existing ${type} seed contains an invalid or duplicate profile ID`);
    }
    ids.add(Number(profile.id));
    return profile;
  });
}

function seedDocument(profiles, previousDocument) {
  const previousProfiles = Array.isArray(previousDocument)
    ? previousDocument
    : previousDocument?.profiles;
  const previousTimestamp = Array.isArray(previousDocument)
    ? null
    : previousDocument?.generatedAt || previousDocument?.seedVersion || null;
  const unchanged = Array.isArray(previousProfiles) &&
    JSON.stringify(profiles) === JSON.stringify(previousProfiles);
  const generatedAt = unchanged && previousTimestamp
    ? previousTimestamp
    : new Date().toISOString();
  return { seedVersion: generatedAt, generatedAt, profiles };
}

async function writeSeedAtomically(targetPath, data) {
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  try {
    await fs.writeFile(tempPath, JSON.stringify(data, null, 2));
    await fs.rename(tempPath, targetPath);
  } catch (error) {
    try {
      await fs.unlink(tempPath);
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") console.warn(`Could not remove temporary seed ${tempPath}: ${cleanupError.message}`);
    }
    throw error;
  }
}

async function rebuildActors() {
  console.log("\n=== Rebuilding Actors Seed ===");
  const existingDocument = JSON.parse(await fs.readFile(actorsPath, "utf8"));
  const existingActors = readSeedProfiles(existingDocument, "actor", false);
  console.log(`Loaded ${existingActors.length} actors from ${actorsPath}`);
  const existingById = new Map(existingActors.map((actor) => [actor.id, actor]));

  let done = 0;
  const rebuilt = await mapWithConcurrency(existingActors, PROFILE_CONCURRENCY, async (actor) => {
    try {
      const result = requireCacheableProfile(await retry(() => buildActor(actor.id)), "actor");
      if (result.scoring_version !== SCORING_CONFIG.SCORING_VERSION) {
        throw new Error("Actor profile uses an unexpected scoring version");
      }
      done++;
      if (done % 10 === 0 || done === existingActors.length) {
        console.log(`Actors progress: ${done}/${existingActors.length}`);
      }
      return result;
    } catch (err) {
      console.warn(`Failed to rebuild actor ${actor.name} (${actor.id}): ${err.message}`);
      if (forceFull) throw err;
      const previous = existingById.get(actor.id);
      return previous?.scoring_version === SCORING_CONFIG.SCORING_VERSION &&
        isCacheableProfile(previous, "actor") ? previous : null;
    }
  });

  const sortedActors = rebuilt
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.id - b.id);
  if (sortedActors.length < Math.ceil(existingActors.length * MIN_PROFILE_RATIO)) {
    throw new Error(`Actor seed validation failed: ${sortedActors.length}/${existingActors.length} profiles remain`);
  }

  await writeSeedAtomically(actorsPath, seedDocument(sortedActors, existingDocument));
  console.log(`Saved ${sortedActors.length} actors to ${actorsPath}. Top actor: ${sortedActors[0].name} (${sortedActors[0].score})`);
}

async function rebuildDirectors() {
  console.log("\n=== Rebuilding Directors Seed ===");
  const existingDocument = JSON.parse(await fs.readFile(directorsPath, "utf8"));
  const existingDirectors = readSeedProfiles(existingDocument, "director", false);
  const benchmarkRaw = await fs.readFile(path.resolve(__dirname, "../directors.json"), "utf8");
  const benchmark = JSON.parse(benchmarkRaw).filter((item) => item.tmdb_id);
  if (!benchmark.some((item) => item.tmdb_id === 525)) {
    benchmark.push({ name: "Christopher Nolan", tmdb_id: 525 });
  }
  const benchmarkById = new Map(benchmark.map((director) => [director.tmdb_id, director]));

  const items = [...new Map([
    ...existingDirectors.map((director) => [director.id, { id: director.id, name: director.name }]),
    ...benchmark.map((director) => [director.tmdb_id, { id: director.tmdb_id, name: director.name }])
  ]).values()];
  const existingById = new Map(existingDirectors.map((director) => [director.id, director]));

  let done = 0;
  const rebuilt = await mapWithConcurrency(items, PROFILE_CONCURRENCY, async (item) => {
    try {
      const result = requireCacheableProfile(await retry(() => buildDirector(item.id)), "director");
      if (result.scoring_version !== DIRECTOR_SCORING_VERSION) {
        throw new Error("Director profile uses an unexpected scoring version");
      }
      if (result.valid_work_count < 3) {
        throw new Error("Director profile has fewer than three valid works");
      }
      done++;
      if (done % 10 === 0 || done === items.length) {
        console.log(`Directors progress: ${done}/${items.length}`);
      }
      return result;
    } catch (err) {
      console.warn(`Failed to rebuild director ${item.name} (${item.id}): ${err.message}`);
      if (forceFull) throw err;
      const previous = existingById.get(item.id);
      return previous?.scoring_version === DIRECTOR_SCORING_VERSION &&
        isCacheableProfile(previous, "director") ? previous : null;
    }
  });

  const sortedDirectors = rebuilt
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.id - b.id);
  if (sortedDirectors.length < Math.ceil(existingDirectors.length * MIN_PROFILE_RATIO)) {
    throw new Error(`Director seed validation failed: ${sortedDirectors.length}/${existingDirectors.length} profiles remain`);
  }
  await writeSeedAtomically(directorsPath, seedDocument(sortedDirectors, existingDocument));
  console.log(`Saved ${sortedDirectors.length} directors to ${directorsPath}`);
  console.log("Benchmark sync:", benchmarkById.has(525) ? "Christopher Nolan (525) included" : "Christopher Nolan missing");
}

async function main() {
  const start = Date.now();
  if (forceFull) console.log("Force-full mode: any failed profile will stop the seed update.");
  await rebuildActors();
  await rebuildDirectors();
  const actorSeed = readSeedProfiles(JSON.parse(await fs.readFile(actorsPath, "utf8")), "actor")
    .slice(0, 10);
  const directorSeed = readSeedProfiles(JSON.parse(await fs.readFile(directorsPath, "utf8")), "director")
    .slice(0, 10);
  console.log("\n=== Top 10 Actors (Actors v29) ===");
  actorSeed.forEach((actor, index) => console.log(`${index + 1}. ${actor.name}: ${Number(actor.score).toFixed(2)}`));
  console.log("\n=== Top 10 Directors (Directors v6) ===");
  directorSeed.forEach((director, index) => console.log(`${index + 1}. ${director.name}: ${Number(director.score).toFixed(2)}`));
  console.log(`\nRebuild finished in ${((Date.now() - start) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});

