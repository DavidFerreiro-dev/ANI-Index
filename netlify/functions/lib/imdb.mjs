// Server-side / backend IMDb helper for Netlify Functions & scripts
// Provides direct weighted rating blends and dual reviews fetching.
import { fetchImdbReviews } from "../imdb-reviews.mjs";

const JSDELIVR_IMDB_URL = "https://cdn.jsdelivr.net/gh/DavidFerreiro-dev/ANI-Index@data/imdb-ratings.json";
const CACHE_DURATION_MS = 24 * 60 * 60 * 1000;

let cachedRatings = null;
let cachedRatingsAt = 0;
let loadPromise = null;

export async function getBackendImdbRatings(timeoutMs = 5000) {
  if (cachedRatings && Date.now() - cachedRatingsAt < CACHE_DURATION_MS) return cachedRatings;
  if (loadPromise) return loadPromise;

  const request = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(JSDELIVR_IMDB_URL, { signal: controller.signal });
        if (res.status === 429 || res.status >= 500) {
          if (attempt === 2) throw new Error(`IMDb ratings dataset HTTP ${res.status}`);
          const retryAfter = Number(res.headers.get("retry-after")) || 0;
          await new Promise((resolve) => setTimeout(resolve,
            Math.max(Math.min(retryAfter * 1000, 3000), 500 * (2 ** attempt))));
          continue;
        }
        if (!res.ok) {
          const error = new Error(`IMDb ratings dataset HTTP ${res.status}`);
          error.retryable = false;
          throw error;
        }
        const ratings = await res.json();
        if (!ratings || typeof ratings !== "object" || Array.isArray(ratings) || Object.keys(ratings).length === 0) {
          throw new Error("IMDb ratings dataset is empty or invalid");
        }
        cachedRatings = ratings;
        cachedRatingsAt = Date.now();
        return cachedRatings;
      } catch (error) {
        if (attempt === 2 || error.retryable === false) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error("IMDb ratings dataset unavailable after retries");
  })();

  loadPromise = request;
  try {
    return await request;
  } finally {
    if (loadPromise === request) loadPromise = null;
  }
}

export function computeDualRating(tmdbRating, imdbRating, imdbWeight = 0.6) {
  const tmdb = Number(tmdbRating);
  const imdb = Number(imdbRating);
  const validTmdb = Number.isFinite(tmdb) && tmdb > 0 ? tmdb : 0;
  const validImdb = Number.isFinite(imdb) && imdb > 0 ? imdb : 0;
  if (validImdb > 0) {
    return (imdbWeight * validImdb) + ((1 - imdbWeight) * validTmdb);
  }
  return validTmdb;
}

export { fetchImdbReviews };

