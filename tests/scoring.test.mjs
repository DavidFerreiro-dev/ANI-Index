import test from "node:test";
import assert from "node:assert/strict";
import {
  awardsScore,
  getFranchiseKey,
  isMajorActingAward,
  normalizeAwardWorkTitle,
  passesMovieVoteThreshold,
  passesTvVoteThreshold,
  validCredits
} from "../netlify/functions/lib/scoring.mjs";

test("counts Oscar wins and nominations as acting awards", () => {
  const [score, , count, , counted] = awardsScore([
    {
      label: "Academy Award for Best Actor",
      awardQid: "Q103916",
      kind: "won",
      year: "1998",
      work: "As Good as It Gets"
    },
    {
      label: "Premio Óscar al mejor actor de reparto",
      awardQid: "Q106301",
      kind: "nominated",
      year: "1993",
      work: "A Few Good Men"
    }
  ]);

  assert.equal(count, 2);
  assert.ok(score >= 75);
  assert.deepEqual(counted.map((award) => award.kind), ["won", "nominated"]);
  assert.equal(counted[1].role, "supporting");

  const qidOnlyNomination = awardsScore([
    { label: "Q106291", awardQid: "Q106291", kind: "nominated" }
  ])[4][0];
  assert.equal(qidOnlyNomination.role, "supporting");
});

test("major acting nominations identify their linked work", () => {
  const award = {
    label: "BAFTA Award for Best Actor in a Leading Role",
    kind: "nominated",
    work: "A Film",
    work_imdb_id: "tt1234567"
  };

  assert.equal(isMajorActingAward(award), true);
  assert.equal(normalizeAwardWorkTitle("A Film"), normalizeAwardWorkTitle("a-film"));
});

test("valid credits defer vote eligibility until IMDb enrichment and promote awarded roles", () => {
  const today = new Date().toISOString().slice(0, 10);
  const credits = [
    { id: 1, title: "Indie Feature", character: "Lead", order: 3, vote_count: 0, release_date: "2020-01-01" },
    { id: 2, title: "Awarded Feature", character: "Supporting", order: 8, vote_count: 0, release_date: "2019-01-01" },
    { id: 3, title: "Future Feature", character: "Lead", order: 0, vote_count: 100, release_date: "2999-01-01" },
    { id: 4, title: "Minor Feature", character: "Supporting", order: 8, vote_count: 0, release_date: "2018-01-01" }
  ];
  const promotedNames = new Set([normalizeAwardWorkTitle("Awarded Feature")]);
  const valid = validCredits(credits, promotedNames);

  assert.equal(valid.some((credit) => credit.id === 1), true);
  assert.equal(valid.find((credit) => credit.id === 2)?.order, 1);
  assert.equal(valid.find((credit) => credit.id === 2)?.isAwardPromoted, true);
  assert.equal(valid.some((credit) => credit.id === 3), false);
  assert.equal(valid.some((credit) => credit.id === 4), true);
});

test("movie and TV vote gates exclude titles without enough audience votes", () => {
  assert.equal(passesMovieVoteThreshold({ order: 3, vote_count: 5, imdb_votes: 345 }), false);
  assert.equal(passesMovieVoteThreshold({ order: 3, vote_count: 24, imdb_votes: 999 }), false);
  assert.equal(passesMovieVoteThreshold({ order: 3, vote_count: 25, imdb_votes: 0 }), true);
  assert.equal(passesMovieVoteThreshold({ order: 0, vote_count: 0, imdb_votes: 1000 }), true);
  assert.equal(passesMovieVoteThreshold({ order: 8, vote_count: 0, imdb_votes: 999 }), false);

  assert.equal(passesTvVoteThreshold({ vote_count: 24, imdb_votes: 999 }), false);
  assert.equal(passesTvVoteThreshold({ vote_count: 25, imdb_votes: 0 }), true);
  assert.equal(passesTvVoteThreshold({ vote_count: 0, imdb_votes: 1000 }), true);
});

test("known franchise titles share a key after subtitles and numbering", () => {
  assert.equal(getFranchiseKey("The Avengers: Endgame"), getFranchiseKey("Avengers 3"));
  assert.equal(getFranchiseKey("Padre no hay más que uno 2"), getFranchiseKey("Father There Is Only One"));
  assert.equal(getFranchiseKey("John Wick - Chapter 4"), "known:john-wick");
});
