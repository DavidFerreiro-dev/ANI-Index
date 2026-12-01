function ratingLabel(value) {
  const rating = Number(value);
  return Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : "—";
}

function voteLabel(value) {
  const votes = Number(value);
  return Number.isFinite(votes) && votes > 0 ? votes.toLocaleString() : "0";
}

export default function ProjectRatingPair({ project }) {
  const imdbRating = ratingLabel(project.imdb_rating);
  const tmdbRating = ratingLabel(project.tmdb_rating ?? project.rating);

  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap" aria-label={`IMDb ${imdbRating}; TMDb ${tmdbRating}`}>
      <span
        title={`IMDb ${imdbRating} · ${voteLabel(project.imdb_votes)} votes`}
        className="rounded border border-amber-400/30 bg-amber-400/10 px-1 py-0.5 text-[10px] font-semibold tabular-nums text-amber-300"
      >
        IMDb {imdbRating}
      </span>
      <span
        title={`TMDb ${tmdbRating} · ${voteLabel(project.tmdb_votes ?? project.vote_count)} votes`}
        className="rounded border border-sky-400/30 bg-sky-400/10 px-1 py-0.5 text-[10px] font-semibold tabular-nums text-sky-300"
      >
        TMDb {tmdbRating}
      </span>
    </span>
  );
}
