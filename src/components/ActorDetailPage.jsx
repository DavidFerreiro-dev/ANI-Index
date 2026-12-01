import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, ArrowLeft, Award, Check, Code2, Copy, Download, ExternalLink, Film, Loader2, RotateCcw, Search, SlidersHorizontal, Sparkles, Tv } from "lucide-react";
import ScoreBadge from "./ScoreBadge.jsx";
import EmbedDialog from "./EmbedDialog.jsx";
import { AwardEmblem, detectMajorAwardType } from "./AwardEmblems.jsx";
import { formatAniScore } from "../utils/aniScore.js";
import { cacheActor, getCachedActor, getDynamicCachedActor } from "../utils/actorCache.js";

const GENRE_GROUPS = [
  [28, 12], [80, 53, 9648], [878, 14], [10749, 18],
  [16], [10751], [35], [27], [10402], [36, 10752], [37], [99]
];

const DEFAULT_WEIGHTS = { quality: 40, awards: 30, versatility: 10, sentiment: 10, commercial: 10 };
const clamp = (v) => Math.max(0, Math.min(100, v));

function computeDualBayesClient(tmdbRating, tmdbVotes, imdbRating, imdbVotes, imdbWeight) {
  const m = 200;
  const C = 6.5;
  const vT = Number(tmdbVotes) || 0;
  const rT = Number(tmdbRating) || 0;
  const bayesTmdb = (vT / (vT + m)) * rT + (m / (vT + m)) * C;
  const vI = Number(imdbVotes) || 0;
  const rI = Number(imdbRating) || 0;
  if (rI > 0 && vI >= 10) {
    const bayesImdb = (vI / (vI + m)) * rI + (m / (vI + m)) * C;
    return (imdbWeight * bayesImdb) + ((1 - imdbWeight) * bayesTmdb);
  }
  return bayesTmdb;
}

function simulateAniScore(actor, enabledWorkKeys, enabledAwardIndices, simWeights, simImdbPct) {
  const rawWorks = (actor.works || []).filter((w) => enabledWorkKeys.has(`${w.media_type}:${w.id}`));
  const allAwards = actor.counted_awards || [];
  const activeAwards = allAwards.filter((_, i) => enabledAwardIndices.has(i));

  // Recalculate Bayesian per work if custom IMDb/TMDb split is active
  const works = rawWorks.map((w) => {
    const imdbW = simImdbPct !== null ? simImdbPct / 100 : (w.media_type === "tv" ? 0.75 : 0.60);
    const b = simImdbPct !== null
      ? computeDualBayesClient(w.tmdb_rating, w.tmdb_votes, w.imdb_rating, w.imdb_votes, imdbW)
      : (Number(w.bayesian) || 6.5);
    return { ...w, simBayes: b };
  });

  // 1. Awards Prestige (Simulation 2)
  const totalAwardPts = activeAwards.reduce((sum, a) => sum + (Number(a.points) || 0), 0);
  let simAwards = clamp(Math.min(100, Math.log(1 + totalAwardPts) * 100 / Math.log(101)));
  const wonOscar = activeAwards.some((a) => detectMajorAwardType(a.label, a.awardQid) === "oscar" && a.kind === "won");
  const wonLeadOscar = activeAwards.some((a) => detectMajorAwardType(a.label, a.awardQid) === "oscar" && a.kind === "won" && a.role === "lead");
  const wonOscarsCount = activeAwards.filter((a) => detectMajorAwardType(a.label, a.awardQid) === "oscar" && a.kind === "won").length;
  if (wonOscar) simAwards = Math.max(simAwards, 75);
  if (!wonLeadOscar && wonOscarsCount < 2) simAwards = Math.min(simAwards, 92);

  // 2. Quality + Versatility on active works (Simulation 1)
  const computeForWorks = (subset) => {
    if (!subset.length) return { quality: 0, versatility: 0 };
    const workCount = subset.length;
    const isShortCareer = workCount >= 3 && workCount <= 10;
    const selectedCount = isShortCareer
      ? Math.min(5, workCount)
      : workCount <= 6 ? workCount : workCount >= 14 ? 8 : Math.round(6 + ((workCount - 6) * 2) / 8);

    const ranked = subset.map((w) => {
      let rw;
      if (w.media_type === "tv" && typeof w.tv_weight === "number") {
        rw = w.tv_weight;
      } else {
        const o = w.is_award_promoted ? Math.min(w.order ?? 99, 1) : (w.order ?? 99);
        rw = isShortCareer
          ? (o === 0 ? 1.35 : o === 1 ? 1.05 : o === 2 ? 0.65 : o <= 5 ? 0.15 : 0.05)
          : (o === 0 ? 1.0 : o === 1 ? 0.8 : o === 2 ? 0.6 : o <= 5 ? 0.35 : 0.1);
      }
      rw *= (w.franchise_multiplier ?? 1);
      return { bayesian: w.simBayes, roleWeight: rw };
    }).sort((a, b) => (b.bayesian * b.roleWeight) - (a.bayesian * a.roleWeight))
      .slice(0, selectedCount);

    const n = ranked.reduce((s, x) => s + x.roleWeight, 0);
    const q = n ? ranked.reduce((s, x) => s + x.roleWeight * x.bayesian, 0) / n : 0;
    const midpoint = isShortCareer ? 6.40 : 6.5;
    const maximum = isShortCareer ? 7.45 : 7.8;
    const qNorm = q <= midpoint
      ? 25 + ((q - 6.0) / (midpoint - 6.0)) * 30
      : 55 + ((q - midpoint) / (maximum - midpoint)) * 45;

    const groups = new Set();
    for (const w of subset) {
      const effOrder = w.is_award_promoted ? Math.min(w.order ?? 99, 1) : (w.order ?? 99);
      if (effOrder <= 3 && (w.tmdb_rating || 0) >= 6.5) {
        GENRE_GROUPS.forEach((ids, idx) => {
          if ((w.genre_ids || []).some((gid) => ids.includes(gid))) groups.add(idx);
        });
      }
    }
    return { quality: clamp(qNorm), versatility: clamp((groups.size / 6) * 100) };
  };

  const cineWorks = works.filter((w) => w.media_type === "movie");
  const cineMean = cineWorks.length ? cineWorks.reduce((s, w) => s + w.simBayes, 0) / cineWorks.length : 0;
  const combinedWorks = works.filter((w) => w.media_type === "movie" || !cineWorks.length || w.simBayes >= cineMean);

  // 3. Pillar Weights & Final Blend (Simulation 3)
  const scoreFrom = (subset) => {
    const { quality: q, versatility: v } = computeForWorks(subset);
    const p = {
      quality: q,
      versatility: v,
      sentiment: actor.pillars?.sentiment ?? null,
      commercial: actor.pillars?.commercial ?? 65
    };
    const weights = {
      quality: simWeights.quality / 100,
      versatility: simWeights.versatility / 100,
      sentiment: simWeights.sentiment / 100,
      commercial: simWeights.commercial / 100
    };
    const avail = Object.keys(weights).filter((k) => p[k] !== null && weights[k] > 0);
    const wTotal = avail.reduce((s, k) => s + weights[k], 0);
    const base = wTotal ? avail.reduce((s, k) => s + (p[k] * weights[k]) / wTotal, 0) : 0;

    const awShare = Math.max(0, Math.min(0.60, simWeights.awards / 100));
    let sc = simAwards >= base
      ? ((1 - awShare) * base) + (awShare * simAwards)
      : (() => {
          const excess = Math.max(0, base - simAwards - 18);
          const brake = Math.min(0.30, (awShare / 2)) * Math.min(1, excess / 24);
          return ((1 - brake) * base) + (brake * simAwards);
        })();
    const missing = ["quality", "versatility", "sentiment", "commercial"].filter((k) => p[k] === null).length;
    if (missing >= 1 && missing <= 2) sc = Math.min(sc, 89);
    return { score: Math.min(100, sc), pillars: { ...p, awards: simAwards } };
  };

  const cineRes = cineWorks.length ? scoreFrom(cineWorks) : null;
  const combRes = scoreFrom(combinedWorks);
  return cineRes && cineRes.score > combRes.score ? cineRes : combRes;
}

export default function ActorDetailPage({ actorParam, onBack, onOpenMovie }) {
  const [actor, setActor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [embedOpen, setEmbedOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Simulation 1 & 2 state
  const [enabledWorks, setEnabledWorks] = useState(new Set());
  const [enabledAwards, setEnabledAwards] = useState(new Set());

  // Simulation 3 state: pillar weights & IMDb/TMDb split
  const [simWeights, setSimWeights] = useState(DEFAULT_WEIGHTS);
  const [simImdbPct, setSimImdbPct] = useState(null); // null = default (60% movie / 75% TV)

  // Works table filter & sort state
  const [workSearch, setWorkSearch] = useState("");
  const [workTypeFilter, setWorkTypeFilter] = useState("all"); // all | movie | tv
  const [decadeFilter, setDecadeFilter] = useState("all"); // all | 2020s | 2010s | 2000s | pre2000
  const [onlyPromoted, setOnlyPromoted] = useState(false);
  const [onlyCriticalMass, setOnlyCriticalMass] = useState(false);
  const [sortBy, setSortBy] = useState("final_rating"); // final_rating | imdb_rating | tmdb_rating | title | order | year | franchise_multiplier
  const [sortDir, setSortDir] = useState("desc"); // asc | desc

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");

    async function load() {
      try {
        const idMatch = String(actorParam || "").match(/(?:^|-)(\d+)$/);
        let personId = idMatch ? Number(idMatch[1]) : null;

        if (!personId) {
          const query = decodeURIComponent(String(actorParam || "")).replace(/-/g, " ").trim();
          const sRes = await fetch(`/api/search?q=${encodeURIComponent(query)}&mode=Actors`);
          if (sRes.ok) {
            const list = await sRes.json();
            if (list?.[0]?.id) personId = list[0].id;
          }
        }
        if (!personId) throw new Error("Actor no encontrado");

        const cached = getDynamicCachedActor(personId) || getCachedActor(personId);
        if (cached && Array.isArray(cached.works) && cached.works.length > 0 && Array.isArray(cached.counted_awards)) {
          if (active) {
            setActor(cached);
            setEnabledWorks(new Set(cached.works.map((w) => `${w.media_type}:${w.id}`)));
            setEnabledAwards(new Set(cached.counted_awards.map((_, i) => i)));
            setLoading(false);
          }
          return;
        }

        const res = await fetch(`/api/actors/${personId}`);
        if (!res.ok) throw new Error("No se pudo cargar la ficha completa del actor");
        const data = await res.json();
        cacheActor(data);
        if (active) {
          setActor(data);
          setEnabledWorks(new Set((data.works || []).map((w) => `${w.media_type}:${w.id}`)));
          setEnabledAwards(new Set((data.counted_awards || []).map((_, i) => i)));
        }
      } catch (err) {
        if (active) setError(err.message || "Error al cargar el actor");
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => { active = false; };
  }, [actorParam]);

  const isModified = useMemo(() => {
    if (!actor) return false;
    const weightsChanged = Object.keys(DEFAULT_WEIGHTS).some((k) => simWeights[k] !== DEFAULT_WEIGHTS[k]);
    return enabledWorks.size !== (actor.works || []).length ||
      enabledAwards.size !== (actor.counted_awards || []).length ||
      weightsChanged ||
      simImdbPct !== null;
  }, [actor, enabledWorks, enabledAwards, simWeights, simImdbPct]);

  const simResult = useMemo(() => {
    if (!actor) return null;
    if (!isModified) return { score: actor.score, pillars: actor.pillars };
    return simulateAniScore(actor, enabledWorks, enabledAwards, simWeights, simImdbPct);
  }, [actor, isModified, enabledWorks, enabledAwards, simWeights, simImdbPct]);

  const filteredAndSortedWorks = useMemo(() => {
    const q = workSearch.trim().toLowerCase();
    const list = (actor?.works || []).filter((w) => {
      if (q && !(w.title || "").toLowerCase().includes(q)) return false;
      if (workTypeFilter !== "all" && w.media_type !== workTypeFilter) return false;
      if (onlyPromoted && !w.is_award_promoted) return false;
      if (onlyCriticalMass && (w.tmdb_votes || 0) < 50 && (w.imdb_votes || 0) < 1000) return false;
      const yr = Number(w.year) || 0;
      if (decadeFilter === "2020s" && yr < 2020) return false;
      if (decadeFilter === "2010s" && (yr < 2010 || yr >= 2020)) return false;
      if (decadeFilter === "2000s" && (yr < 2000 || yr >= 2010)) return false;
      if (decadeFilter === "pre2000" && yr >= 2000) return false;
      return true;
    });

    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortBy === "title") return dir * (a.title || "").localeCompare(b.title || "");
      if (sortBy === "order") return dir * ((a.order ?? 99) - (b.order ?? 99));
      if (sortBy === "year") return dir * ((Number(a.year) || 0) - (Number(b.year) || 0));
      if (sortBy === "imdb_rating") return dir * ((a.imdb_rating ?? -1) - (b.imdb_rating ?? -1));
      if (sortBy === "tmdb_rating") return dir * ((a.tmdb_rating ?? 0) - (b.tmdb_rating ?? 0));
      if (sortBy === "franchise_multiplier") return dir * ((a.franchise_multiplier ?? 1) - (b.franchise_multiplier ?? 1));
      return dir * ((a.final_rating ?? 0) - (b.final_rating ?? 0));
    });
  }, [actor, workSearch, workTypeFilter, decadeFilter, onlyPromoted, onlyCriticalMass, sortBy, sortDir]);

  if (loading) {
    return (
      <div className="min-h-screen bg-coal grid place-items-center text-slate-300">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="animate-spin text-sky-400" size={40} />
          <p className="text-sm font-medium">Cargando auditoría completa del actor...</p>
        </div>
      </div>
    );
  }

  if (error || !actor) {
    return (
      <div className="min-h-screen bg-coal grid place-items-center p-6 text-center">
        <div className="max-w-md rounded-2xl border border-line bg-card p-6">
          <p className="text-rose-400 font-semibold mb-4">{error || "Actor no encontrado"}</p>
          <button onClick={onBack} className="rounded-xl bg-sky-500 px-4 py-2 text-sm font-bold text-black hover:bg-sky-400">
            Volver al ranking
          </button>
        </div>
      </div>
    );
  }

  const slug = actor.name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const countedAwards = actor.counted_awards || [];
  const topAward = [...countedAwards].sort((a, b) => (b.points || 0) - (a.points || 0))[0] || null;
  const wonOscar = countedAwards.some((a) => detectMajorAwardType(a.label, a.awardQid) === "oscar" && a.kind === "won");
  const delta = (simResult?.score ?? actor.score) - actor.score;

  function resetAllSimulations() {
    setEnabledWorks(new Set((actor.works || []).map((w) => `${w.media_type}:${w.id}`)));
    setEnabledAwards(new Set(countedAwards.map((_, i) => i)));
    setSimWeights(DEFAULT_WEIGHTS);
    setSimImdbPct(null);
  }

  function copyDirectLink() {
    const url = `${window.location.origin}/actor/detail/${slug}-${actor.id}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    }).catch(() => {});
  }

  function exportCsv() {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [
      ["SECTION", "METADATA"],
      ["Actor", "TMDb ID", "IMDb ID", "Wikidata ID", "Base Score", "Simulated Score", "Version"].map(esc).join(","),
      [actor.name, actor.id, actor.imdb_id ?? "", actor.wikidata_id ?? "", formatAniScore(actor.score, true), formatAniScore(simResult?.score ?? actor.score, true), `v${actor.scoring_version}`].map(esc).join(","),
      [],
      ["SECTION", "WORKS"],
      ["Active in Sim", "Title", "Media Type", "Year", "Billing Order", "Award Promoted", "TV Participation %", "Franchise Mult", "IMDb Rating", "IMDb Votes", "TMDb Rating", "TMDb Votes", "Final Rating"].map(esc).join(","),
      ...(actor.works || []).map((w) => [
        enabledWorks.has(`${w.media_type}:${w.id}`) ? "Yes" : "No",
        w.title, w.media_type, w.year, w.order, w.is_award_promoted ? "Yes" : "No",
        w.participation_pct ?? "", w.franchise_multiplier ?? 1,
        w.imdb_rating ?? "", w.imdb_votes ?? "", w.tmdb_rating, w.tmdb_votes, w.final_rating
      ].map(esc).join(",")),
      [],
      ["SECTION", "AWARDS"],
      ["Active in Sim", "Award", "Kind", "Role", "Tier", "Work", "Year", "Points"].map(esc).join(","),
      ...countedAwards.map((a, idx) => [
        enabledAwards.has(idx) ? "Yes" : "No",
        a.label, a.kind, a.role, a.tier, a.work, a.year, a.points
      ].map(esc).join(","))
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slug}-ani-audit.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const pillarRows = [
    ["quality", "Filmography Quality", simWeights.quality],
    ["awards", "Awards Prestige", simWeights.awards],
    ["versatility", "Genre Versatility", simWeights.versatility],
    ["sentiment", "Critical Sentiment", simWeights.sentiment],
    ["commercial", "Commercial Impact", simWeights.commercial]
  ];

  return (
    <div className="min-h-screen bg-coal text-slate-200 pb-20">
      {/* Top Action Bar */}
      <div className="sticky top-0 z-30 border-b border-line bg-coal/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <button onClick={onBack} className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-4 py-1.5 text-sm font-semibold text-slate-200 hover:border-sky-400 hover:text-white transition">
            <ArrowLeft size={16} /> Volver
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {isModified && (
              <button onClick={resetAllSimulations} className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-400/10 px-3.5 py-1.5 text-xs font-bold text-amber-300 hover:bg-amber-400/20 transition">
                <RotateCcw size={13} /> Restablecer 3 simulaciones
              </button>
            )}
            <button onClick={copyDirectLink} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-3.5 py-1.5 text-xs font-bold text-slate-200 hover:border-sky-400 transition">
              {copiedLink ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
              {copiedLink ? "Enlace copiado" : "Copiar enlace"}
            </button>
            <button onClick={() => setEmbedOpen(true)} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-card px-3.5 py-1.5 text-xs font-bold text-slate-200 hover:border-sky-400 transition">
              <Code2 size={14} /> Embed
            </button>
            <button onClick={exportCsv} className="inline-flex items-center gap-1.5 rounded-full bg-sky-400 px-4 py-1.5 text-xs font-extrabold text-sky-950 hover:bg-sky-300 transition">
              <Download size={14} /> Exportar CSV
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-4 pt-8 space-y-8">
        {/* Hero Profile + External Links */}
        <section className="flex flex-col md:flex-row gap-6 items-start rounded-3xl border border-line bg-card/60 p-6">
          {actor.profile ? (
            <img src={`https://image.tmdb.org/t/p/w500${actor.profile}`} alt={actor.name} className="h-60 w-40 shrink-0 rounded-2xl object-cover object-top border border-line shadow-xl mx-auto md:mx-0" />
          ) : (
            <div className="grid h-60 w-40 shrink-0 place-items-center rounded-2xl border border-line bg-coal text-slate-500 mx-auto md:mx-0">No photo</div>
          )}

          <div className="flex-1 min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-3xl sm:text-4xl font-black text-white">{actor.name}</h1>
              <ScoreBadge score={simResult?.score ?? actor.score} size={68} isDetailed />
              {isModified && (
                <span className={`rounded-full px-3 py-1 text-xs font-extrabold ${delta >= 0 ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30" : "bg-rose-500/15 text-rose-300 border border-rose-500/30"}`}>
                  Simulación: {delta >= 0 ? "+" : ""}{delta.toFixed(2)} pts (base {actor.score.toFixed(2)})
                </span>
              )}
              {wonOscar && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-300">
                  <AwardEmblem type="oscar" size={18} /> Oscar Winner
                </span>
              )}
            </div>

            <p className="text-sm text-slate-300 leading-relaxed">{actor.summary || "No biography available."}</p>

            {/* External Links */}
            <div className="flex flex-wrap gap-2 pt-1">
              {actor.imdb_id && (
                <a href={`https://www.imdb.com/name/${actor.imdb_id}/`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-bold text-amber-300 hover:bg-amber-500/20">
                  IMDb <ExternalLink size={12} />
                </a>
              )}
              <a href={`https://www.themoviedb.org/person/${actor.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/20">
                TMDb <ExternalLink size={12} />
              </a>
              {actor.wikidata_id && (
                <a href={`https://www.wikidata.org/wiki/${actor.wikidata_id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20">
                  Wikidata <ExternalLink size={12} />
                </a>
              )}
            </div>
          </div>
        </section>

        {/* Top Award + Pillar Breakdown */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="rounded-2xl border border-amber-500/30 bg-gradient-to-br from-amber-950/30 to-card p-5 flex flex-col justify-between">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <Sparkles size={14} /> Premio más importante
              </span>
              {topAward ? (
                <div className="mt-4 flex items-start gap-3.5">
                  <AwardEmblem type={detectMajorAwardType(topAward.label, topAward.awardQid) || "oscar"} size={44} className="shrink-0" />
                  <div>
                    <p className="font-bold text-white leading-snug">{topAward.label}</p>
                    <p className="text-xs text-slate-300 mt-1">
                      {topAward.kind === "won" ? "Ganador/a" : "Nominado/a"}
                      {topAward.work ? ` · ${topAward.work}` : ""}
                      {topAward.year ? ` (${topAward.year})` : ""}
                    </p>
                    <p className="text-xs font-mono text-amber-300 mt-2">Peso: +{topAward.points} pts · Tier {topAward.tier}</p>
                  </div>
                </div>
              ) : (
                <p className="mt-4 text-sm text-slate-400">Sin premios mayores registrados en Wikidata.</p>
              )}
            </div>
          </div>

          <div className="lg:col-span-2 rounded-2xl border border-line bg-card/50 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">Desglose de Pilares {isModified ? "(Simulado)" : `(v${actor.scoring_version})`}</h2>
              {isModified && (
                <button onClick={resetAllSimulations} className="inline-flex items-center gap-1 text-xs font-bold text-sky-400 hover:underline">
                  <RotateCcw size={12} /> Restablecer
                </button>
              )}
            </div>
            <div className="space-y-2.5">
              {pillarRows.map(([k, label, w]) => {
                const val = simResult?.pillars?.[k];
                return (
                  <div key={k}>
                    <div className="flex justify-between text-xs sm:text-sm">
                      <span className="font-semibold text-slate-200">{label} <span className="text-slate-400">({w}%)</span></span>
                      <span className="font-bold text-white">{val === null ? "N/A" : formatAniScore(val, true)}</span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-coal">
                      <div className="h-full rounded-full bg-sky-400 transition-all duration-300" style={{ width: `${val ?? 0}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Simulation 3: Interactive Pillar Weights & Source Split */}
        <section className="rounded-2xl border border-line bg-card/40 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                <SlidersHorizontal size={16} className="text-sky-400" /> Simulación 3: Parámetros del Motor (Pesos y Fuente IMDb/TMDb)
              </h2>
              <p className="text-xs text-slate-400">Ajusta los pesos de cada pilar o el porcentaje IMDb/TMDb en tiempo real junto con las simulaciones de obras y premios.</p>
            </div>
            {simImdbPct !== null && (
              <button onClick={() => setSimImdbPct(null)} className="text-xs text-sky-400 hover:underline">
                Usar split nativo (60/40 Cine · 75/25 TV)
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {Object.entries(DEFAULT_WEIGHTS).map(([key, defVal]) => (
              <label key={key} className="rounded-xl border border-line/60 bg-coal/60 p-3 space-y-1.5 text-xs">
                <div className="flex justify-between font-semibold text-slate-200 capitalize">
                  <span>{key}</span>
                  <span className="font-mono text-sky-300">{simWeights[key]}% <span className="text-slate-500">(base {defVal}%)</span></span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={60}
                  value={simWeights[key]}
                  onChange={(e) => setSimWeights((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                  className="w-full accent-sky-400 cursor-pointer"
                />
              </label>
            ))}
            <label className="rounded-xl border border-line/60 bg-coal/60 p-3 space-y-1.5 text-xs">
              <div className="flex justify-between font-semibold text-slate-200">
                <span>Peso IMDb vs TMDb</span>
                <span className="font-mono text-amber-300">
                  {simImdbPct === null ? "Nativo (60/75)" : `${simImdbPct}% / ${100 - simImdbPct}%`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={simImdbPct ?? 60}
                onChange={(e) => setSimImdbPct(Number(e.target.value))}
                className="w-full accent-amber-400 cursor-pointer"
              />
            </label>
          </div>
        </section>

        {/* Works Table + Simulation 1 + Full Filters & Sorting */}
        <section className="rounded-2xl border border-line bg-card/40 overflow-hidden">
          <div className="border-b border-line px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold text-white">Simulación 1: Filmografía y Series ({enabledWorks.size}/{(actor.works || []).length} activas)</h2>
                <p className="text-xs text-slate-400">Filtra, ordena y activa/desactiva obras para simular el impacto en tiempo real.</p>
              </div>
              <div className="flex gap-2 text-xs">
                <button
                  onClick={() => setEnabledWorks(new Set((actor.works || []).map((w) => `${w.media_type}:${w.id}`)))}
                  className="rounded-lg border border-line bg-coal px-2.5 py-1 font-semibold text-slate-300 hover:text-white"
                >
                  Activar todas
                </button>
                <button
                  onClick={() => setEnabledWorks(new Set())}
                  className="rounded-lg border border-line bg-coal px-2.5 py-1 font-semibold text-slate-300 hover:text-white"
                >
                  Desactivar todas
                </button>
              </div>
            </div>

            {/* Filters & Sorting Bar */}
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <div className="relative flex-1 min-w-[180px]">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={workSearch}
                  onChange={(e) => setWorkSearch(e.target.value)}
                  placeholder="Filtrar por título..."
                  className="w-full rounded-lg border border-line bg-coal pl-8 pr-3 py-1.5 text-slate-200 placeholder:text-slate-500 focus:border-sky-400 outline-none"
                />
              </div>

              <select value={workTypeFilter} onChange={(e) => setWorkTypeFilter(e.target.value)} className="rounded-lg border border-line bg-coal px-2.5 py-1.5 text-slate-200">
                <option value="all">Todos los formatos</option>
                <option value="movie">Solo Cine</option>
                <option value="tv">Solo Series/TV</option>
              </select>

              <select value={decadeFilter} onChange={(e) => setDecadeFilter(e.target.value)} className="rounded-lg border border-line bg-coal px-2.5 py-1.5 text-slate-200">
                <option value="all">Todas las décadas</option>
                <option value="2020s">2020s</option>
                <option value="2010s">2010s</option>
                <option value="2000s">2000s</option>
                <option value="pre2000">Antes de 2000</option>
              </select>

              <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="rounded-lg border border-line bg-coal px-2.5 py-1.5 text-slate-200 font-semibold">
                <option value="final_rating">Ordenar: Ponderada Final</option>
                <option value="imdb_rating">Ordenar: Nota IMDb</option>
                <option value="tmdb_rating">Ordenar: Nota TMDb</option>
                <option value="title">Ordenar: Alfabético</option>
                <option value="order">Ordenar: Billing Order</option>
                <option value="year">Ordenar: Año</option>
                <option value="franchise_multiplier">Ordenar: Peso Saga</option>
              </select>

              <button
                onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-coal px-2.5 py-1.5 font-bold text-sky-300 hover:border-sky-400"
                title="Cambiar dirección de orden"
              >
                <ArrowDownUp size={13} /> {sortDir === "desc" ? "Desc" : "Asc"}
              </button>

              <label className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-coal px-2.5 py-1.5 cursor-pointer">
                <input type="checkbox" checked={onlyPromoted} onChange={(e) => setOnlyPromoted(e.target.checked)} className="accent-amber-400" />
                <span>Premiadas</span>
              </label>

              <label className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-coal px-2.5 py-1.5 cursor-pointer">
                <input type="checkbox" checked={onlyCriticalMass} onChange={(e) => setOnlyCriticalMass(e.target.checked)} className="accent-sky-400" />
                <span>Masa crítica</span>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-coal/80 text-slate-400 border-b border-line">
                <tr>
                  <th className="p-3 w-10">Sim</th>
                  <th className="p-3">Título</th>
                  <th className="p-3">Formato / Rol</th>
                  <th className="p-3">IMDb</th>
                  <th className="p-3">TMDb</th>
                  <th className="p-3">Ponderada</th>
                  <th className="p-3">Saga / Aporte</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/40">
                {filteredAndSortedWorks.map((w) => {
                  const key = `${w.media_type}:${w.id}`;
                  const checked = enabledWorks.has(key);
                  return (
                    <tr key={key} className={`transition ${checked ? "hover:bg-card/60" : "opacity-45 bg-coal/40"}`}>
                      <td className="p-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setEnabledWorks((prev) => {
                              const next = new Set(prev);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            });
                          }}
                          className="h-4 w-4 accent-sky-400 cursor-pointer"
                        />
                      </td>
                      <td className="p-3 font-semibold text-white">
                        <button onClick={() => onOpenMovie?.(w.id, w.title, w.media_type)} className="hover:text-sky-300 text-left">
                          {w.title} {w.year ? <span className="text-slate-400 font-normal">({w.year})</span> : ""}
                        </button>
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded bg-coal px-2 py-0.5 text-[11px] font-bold text-sky-300 border border-line">
                            {w.media_type === "tv" ? <Tv size={11} /> : <Film size={11} />}
                            {w.media_type === "tv" ? `TV ${w.participation_pct ?? ""}%` : `Order #${w.order}`}
                          </span>
                          {w.is_award_promoted && (
                            <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                              Promoted ★
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 font-mono text-amber-300">
                        {w.imdb_rating ? `${w.imdb_rating.toFixed(1)} (${w.imdb_votes.toLocaleString()})` : "—"}
                      </td>
                      <td className="p-3 font-mono text-sky-300">
                        {w.tmdb_rating.toFixed(1)} ({w.tmdb_votes.toLocaleString()})
                      </td>
                      <td className="p-3 font-bold text-white">{w.final_rating.toFixed(1)}</td>
                      <td className="p-3 font-mono text-xs text-slate-300">
                        {w.franchise_multiplier < 1 ? `${Math.round(w.franchise_multiplier * 100)}% saga` : "100%"}
                      </td>
                    </tr>
                  );
                })}
                {filteredAndSortedWorks.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-6 text-center text-slate-400">No hay obras que coincidan con los filtros seleccionados.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Simulation 2: Awards Table */}
        <section className="rounded-2xl border border-line bg-card/40 overflow-hidden">
          <div className="border-b border-line px-5 py-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Award size={18} className="text-amber-400" /> Simulación 2: Premios y Nominaciones ({enabledAwards.size}/{countedAwards.length} activos)
            </h2>
            <div className="flex gap-2 text-xs">
              <button
                onClick={() => setEnabledAwards(new Set(countedAwards.map((_, i) => i)))}
                className="rounded-lg border border-line bg-coal px-2.5 py-1 font-semibold text-slate-300 hover:text-white"
              >
                Activar todos
              </button>
              <button
                onClick={() => setEnabledAwards(new Set())}
                className="rounded-lg border border-line bg-coal px-2.5 py-1 font-semibold text-slate-300 hover:text-white"
              >
                Desactivar todos
              </button>
            </div>
          </div>
          {countedAwards.length === 0 ? (
            <p className="p-5 text-sm text-slate-400">No hay premios válidos de actuación registrados.</p>
          ) : (
            <div className="divide-y divide-line/40">
              {countedAwards.map((a, idx) => {
                const checked = enabledAwards.has(idx);
                const emblemType = detectMajorAwardType(a.label, a.awardQid);
                return (
                  <label key={`${a.label}-${a.year}-${idx}`} className={`flex items-center justify-between gap-4 px-5 py-3 cursor-pointer transition ${checked ? "hover:bg-card/60" : "opacity-45 bg-coal/40"}`}>
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setEnabledAwards((prev) => {
                            const next = new Set(prev);
                            if (next.has(idx)) next.delete(idx);
                            else next.add(idx);
                            return next;
                          });
                        }}
                        className="h-4 w-4 accent-amber-400 shrink-0"
                      />
                      {emblemType && <AwardEmblem type={emblemType} size={28} className="shrink-0" />}
                      <div className="min-w-0">
                        <p className="font-semibold text-sm text-white truncate">{a.label}</p>
                        <p className="text-xs text-slate-400 truncate">
                          {a.kind === "won" ? "Ganador" : "Nominado"} · {a.role} · {a.work || "Trayectoria"} {a.year ? `(${a.year})` : ""}
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-xs font-bold text-amber-300">+{a.points} pts · Tier {a.tier}</span>
                  </label>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {embedOpen && <EmbedDialog item={actor} entity="actor" onClose={() => setEmbedOpen(false)} />}
    </div>
  );
}
