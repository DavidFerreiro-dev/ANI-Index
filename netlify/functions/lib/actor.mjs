import fs from "node:fs";
import path from "node:path";
import { person, movieCredits, tvCredits, externalIds, reviews, movieDirectors, movieDetails, movieExternalIds, tvDetails, tvExternalIds } from "./tmdb.mjs";
import { fetchAwards } from "./wikidata.mjs";
import { getBackendImdbRatings } from "./imdb.mjs";
import {
  compute,
  isMajorActingAward,
  normalizeAwardWorkTitle,
  passesMovieVoteThreshold,
  passesTvVoteThreshold,
  reviewMovies,
  validCredits,
  validWorks,
  tvParticipationWeight
} from "./scoring.mjs";

function prestigeDirectorIds() {
  try {
    const file = path.resolve(process.cwd(), "directors.json");
    const directors = JSON.parse(fs.readFileSync(file, "utf8"));
    return new Set(directors.filter((item) => item.tmdb_id).map((item) => item.tmdb_id));
  } catch {
    return new Set();
  }
}

function sagaCollectionIds() {
  try {
    const file = path.resolve(process.cwd(), "sagas.json");
    return new Set(JSON.parse(fs.readFileSync(file, "utf8"))
      .map((saga) => saga.tmdb_collection_id)
      .filter(Boolean));
  } catch {
    return new Set();
  }
}

function promotedAwardWorkKeys(awards) {
  const keys = new Set();
  for (const award of awards || []) {
    if (!isMajorActingAward(award)) continue;
    if (award.work) keys.add(normalizeAwardWorkTitle(award.work));
    if (award.work_imdb_id) keys.add(award.work_imdb_id.toLowerCase());
  }
  return keys;
}

export async function qualityContext(personId, credits, tv = [], imdbRatings = {}, awards = []) {
  const promotedWorks = promotedAwardWorkKeys(awards);
  const valid = validCredits(credits, promotedWorks);
  const allWorks = validWorks(credits, tv, promotedWorks);
  let leadMovieCount = 0;
  let fewLeadMovies = true;
  let fewWorks = true;
  const weightedMovie = (movie) => {
    const weight = movie.order === 0 ? 1 : movie.order === 1 ? 0.8 :
      movie.order === 2 ? 0.6 : movie.order >= 3 && movie.order <= 5 ? 0.35 : 0.1;
    return weight * (movie.vote_count || 0);
  };
  const topMovies = [...valid]
    .sort((a, b) => weightedMovie(b) - weightedMovie(a))
    .slice(0, 15);
  const prestigeIds = prestigeDirectorIds();
  const sagaIds = sagaCollectionIds();
  const [directorResults, movieDetailsResults] = await Promise.all([
    Promise.all(topMovies.map((movie) => movieDirectors(movie.id))),
    Promise.all(topMovies.map((movie) => movieDetails(movie.id)))
  ]);
  const directorMovieIds = [];
  const sagaMovieIds = [];
  directorResults.forEach((directors, index) => {
    if (directors?.some((director) => director.id === personId)) return;
    if (directors?.some((director) => prestigeIds.has(director.id))) {
      directorMovieIds.push(topMovies[index].id);
    }
  });
  movieDetailsResults.forEach((details, index) => {
    const collectionId = details?.belongs_to_collection?.id;
    if (collectionId && sagaIds.has(collectionId)) sagaMovieIds.push(topMovies[index].id);
  });
  const tvWorks = allWorks.filter((work) => work.media_type === "tv");
  const [movieMetadata, tvDetailsList] = await Promise.all([
    Promise.all(valid.map(async (movie) => {
      const details = await movieDetails(movie.id);
      const ext = details?.imdb_id ? null : await movieExternalIds(movie.id);
      return { details, imdbId: details?.imdb_id || ext?.imdb_id || null };
    })),
    Promise.all(tvWorks.map((series) => tvDetails(series.id)))
  ]);
  const tvDetailsById = new Map(tvWorks.map((series, index) => [series.id, tvDetailsList[index]]));
  const commercialDetails = movieMetadata.map((entry) => entry.details);
  const collectionByMovieId = new Map();
  const imdbIdByWorkKey = new Map();
  const validMovieIds = new Set();
  const today = new Date().toISOString().slice(0, 10);
  commercialDetails.forEach((details, index) => {
    const movie = valid[index];
    const imdbId = movieMetadata[index].imdbId;
    if (imdbId) imdbIdByWorkKey.set(`movie:${movie.id}`, imdbId);
    const releaseDate = details?.release_date || movie.release_date || "";
    const runtime = Number(details?.runtime) || 0;
    const excludedMovie = !details || details.status !== "Released" || details.adult || details.video ||
      (details.genres || []).some((genre) => genre.id === 99 || genre.id === 10770);
    if (!excludedMovie && releaseDate.length >= 10 && releaseDate <= today && (!runtime || runtime >= 45)) {
      validMovieIds.add(movie.id);
    }
    if (details?.belongs_to_collection?.id) {
      collectionByMovieId.set(movie.id, {
        id: details.belongs_to_collection.id,
        name: details.belongs_to_collection.name
      });
    }
  });
  const tvTotalEpisodesById = new Map();
  await Promise.all(tvDetailsList.map(async (details, index) => {
    const series = tvWorks[index];
    let imdbId = details?.external_ids?.imdb_id;
    if (!imdbId) {
      const ext = await tvExternalIds(series.id);
      imdbId = ext?.imdb_id || null;
    }
    if (imdbId) imdbIdByWorkKey.set(`tv:${series.id}`, imdbId);
    const regularSeasons = (details?.seasons || []).filter((s) => Number(s.season_number) > 0);
    const totalRegularEpisodes = regularSeasons.length
      ? regularSeasons.reduce((sum, s) => sum + (Number(s.episode_count) || 0), 0)
      : (Number(details?.number_of_episodes) || 0);
    if (totalRegularEpisodes > 0) {
      tvTotalEpisodesById.set(series.id, totalRegularEpisodes);
    }
  }));
  const filteredWorks = [];
  allWorks.forEach((work) => {
    const mediaType = work.media_type || "movie";
    const imdbId = imdbIdByWorkKey.get(`${mediaType}:${work.id}`);
    if (imdbId) {
      work.imdb_id = imdbId;
      const entry = imdbRatings?.[imdbId];
      if (entry) {
        work.imdb_rating = entry[0];
        work.imdb_votes = entry[1];
      }
    }
    if (mediaType === "movie") {
      if (!validMovieIds.has(work.id)) return;
      const promoted = (work.imdb_id && promotedWorks.has(work.imdb_id.toLowerCase())) ||
        promotedWorks.has(normalizeAwardWorkTitle(work.title)) ||
        promotedWorks.has(normalizeAwardWorkTitle(work.original_title));
      if (promoted) {
        work.isAwardPromoted = true;
        work.order = Math.min(work.order ?? 99, 1);
      }
      if (!passesMovieVoteThreshold(work)) return;
      const col = collectionByMovieId.get(work.id);
      if (col) {
        work.collectionId = col.id;
        work.collectionName = col.name;
      }
      filteredWorks.push(work);
    } else if (mediaType === "tv") {
      const details = tvDetailsById.get(work.id);
      if (!details ||
        ["Planned", "In Production", "Rumored"].includes(details.status) ||
        ["TV Special", "Documentary"].includes(details.type) ||
        (details.genres || []).some((genre) => [99, 10763, 10764, 10767, 10770].includes(genre.id))) return;
      const releaseDate = details.first_air_date || work.release_date || "";
      if (releaseDate.length < 10 || releaseDate > today) return;
      work.release_date = releaseDate;
      work.vote_count = details.vote_count ?? work.vote_count;
      work.vote_average = details.vote_average ?? work.vote_average;
      const promoted = (work.imdb_id && promotedWorks.has(work.imdb_id.toLowerCase())) ||
        promotedWorks.has(normalizeAwardWorkTitle(work.title)) ||
        promotedWorks.has(normalizeAwardWorkTitle(work.original_title));
      if (promoted) {
        work.isAwardPromoted = true;
        work.order = Math.min(work.order ?? 99, 1);
      }
      if (!passesTvVoteThreshold(work)) return;

      const totalEps = tvTotalEpisodesById.get(work.id) || 0;
      const epCount = Number(work.episode_count) || 0;
      work.number_of_episodes = totalEps;
      const { pct, weight: tvWeight } = tvParticipationWeight(epCount, totalEps);
      if (tvWeight <= 0) return;

      work.tvWeight = tvWeight;
      work.participationPct = Math.round(pct);
      work.order = tvWeight >= 1.00 ? 0 : tvWeight >= 0.75 ? 1 : tvWeight >= 0.50 ? 2 : 3;
      filteredWorks.push(work);
    }
  });
  leadMovieCount = filteredWorks.filter((work) =>
    work.media_type === "movie" && work.order <= 3
  ).length;
  fewLeadMovies = leadMovieCount < 5;
  fewWorks = filteredWorks.length < 12;
  const eligibleMovieIds = new Set(filteredWorks
    .filter((work) => work.media_type === "movie")
    .map((work) => work.id));
  const commercialEntries = commercialDetails.map((details, index) => {
    const movie = valid[index];
    const weight = movie.order === 0 ? 1 : movie.order === 1 ? 0.8 :
      movie.order === 2 ? 0.6 : movie.order >= 3 && movie.order <= 5 ? 0.35 : 0.1;
    return {
      id: movie.id,
      title: details?.title || movie.title || "",
      revenue: details?.revenue || 0,
      budget: details?.budget || 0,
      release_date: details?.release_date || movie.release_date || "",
      belongs_to_collection: details?.belongs_to_collection || null,
      weight
    };
  }).filter((movie) => eligibleMovieIds.has(movie.id));
  const standaloneMovies = [];
  const collectionById = new Map();
  for (const movie of commercialEntries) {
    const collectionId = movie.belongs_to_collection?.id;
    if (!collectionId) {
      standaloneMovies.push(movie);
      continue;
    }
    const current = collectionById.get(collectionId);
    if (!current || (movie.revenue || 0) > (current.revenue || 0)) {
      collectionById.set(collectionId, movie);
    }
  }
  const representatives = [...standaloneMovies, ...collectionById.values()];
  const collectionMovies = [...collectionById.values()];
  let commercialMovies;
  if (fewLeadMovies || fewWorks) {
    commercialMovies = representatives;
  } else {
    const standaloneTop = standaloneMovies
      .sort((a, b) => b.weight - a.weight)
      .slice(0, Math.max(0, 10 - collectionMovies.length));
    commercialMovies = [...collectionMovies, ...standaloneTop];
  }
  const commercialExcluded = { saga: 0, revenue: 0, date: 0 };
  commercialMovies.forEach((movie) => {
    if (!movie.revenue) commercialExcluded.revenue++;
    else if (!movie.release_date || Number(movie.release_date.slice(0, 4)) < 1980) commercialExcluded.date++;
  });
  return {
    directorMovieIds,
    directorMovieCount: directorMovieIds.length,
    sagaMovieIds,
    sagaMovieCount: sagaMovieIds.length,
    leadMovieCount,
    commercialMovies,
    commercialMovieCount: commercialMovies.filter((movie) =>
      movie.revenue > 0 &&
      movie.release_date &&
      Number(movie.release_date.slice(0, 4)) >= 1980
    ).length,
    commercialExcluded,
    collectionByMovieId,
    allWorks: filteredWorks
  };
}

export async function buildActor(id, attempt = 0) {
  const [personData, credits, tv, external, imdbRatings] = await Promise.all([
    person(id),
    movieCredits(id),
    tvCredits(id),
    externalIds(id).catch((error) => ({ lookup_error: error.message })),
    getBackendImdbRatings()
  ]);
  const awards = await fetchAwards(external.wikidata_id, {
    name: personData.name,
    birth: personData.birthday,
    imdbId: external.imdb_id
  });
  if (awards.status === "unavailable" && external.lookup_error) {
    awards.error = awards.error || external.lookup_error;
  }
  const qualityOptions = await qualityContext(personData.id, credits, tv, imdbRatings, awards.awards);
  const selectedMovies = reviewMovies(
    qualityOptions.allWorks.filter((work) => work.media_type === "movie")
  );
  const reviewsByMovie = await Promise.all(selectedMovies.map((movie) => reviews(movie.id)));
  personData.imdb_id = external.imdb_id || null;
  personData.wikidata_id = awards.wikidataId || external.wikidata_id || null;
  const actor = compute(personData, credits, awards, reviewsByMovie, selectedMovies, qualityOptions);
  if (actor.valid_work_count === 0) {
    if (attempt < 1) return buildActor(id, attempt + 1);
    throw new Error(`Actor profile ${id} has no valid works after retry`);
  }
  return actor;
}
