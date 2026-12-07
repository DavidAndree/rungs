// Every question Rungs asks, as Cypher against the Relate graph. Shown verbatim in the
// "Under the hood" drawer and mirrored in /queries for the CLI and MCP.

export const Q = {
  search: {
    needs: 'search',
    about: 'Find an occupation by its official title or any of ~54,000 alternate job titles. Everyday words people actually type ("warehouse", "nurse") are pinned to the job they usually mean; then exact titles, then titles that start with the words, then any match, preferring jobs with more matching titles.',
    cypher: `MATCH (o:Occupation)
WITH o, toLower(o.title) AS t, [x IN o.titles WHERE toLower(x) CONTAINS $q] AS hits,
     [p IN $pin WHERE p.code = o.code][0] AS pin
WHERE pin IS NOT NULL OR t CONTAINS $q OR size(hits) > 0
WITH o, t, hits, pin,
     CASE WHEN pin IS NOT NULL THEN 0
          WHEN t = $q OR t = $q + 's' THEN 1
          WHEN any(x IN hits WHERE toLower(x) = $q) THEN 2
          WHEN t STARTS WITH $q THEN 3
          WHEN t CONTAINS ' ' + $q OR any(x IN hits WHERE toLower(x) STARTS WITH $q) THEN 4
          ELSE 5 END AS rank
RETURN o.code AS code, o.title AS title, o.jobZone AS zone, CASE WHEN pin IS NULL AND t CONTAINS $q THEN null
            ELSE coalesce(pin.word, [x IN hits WHERE toLower(x) = $q][0], hits[0]) END AS matched, rank
ORDER BY rank, coalesce(pin.i, 0), size(hits) DESC, size(o.title)
LIMIT 8`,
  },

  profile: {
    needs: 'skills',
    about: 'Your skill fingerprint: what your current job already trains you in.',
    cypher: `MATCH (me:Occupation {code: $code})
OPTIONAL MATCH (me)-[n:NEEDS]->(k:Skill)
WITH me, k, n ORDER BY n.importance * n.level DESC
RETURN me.title AS title, me.description AS description, me.jobZone AS zone,
       me.titles[0..6] AS aka,
       collect({name: k.name, kind: k.kind, importance: n.importance, level: n.level})[0..10] AS skills`,
  },

  moves: {
    needs: 'skills',
    about: 'Next rungs: every career move one STEP away, with the gap recomputed live from YOUR skills (including ones you marked "I already have").',
    cypher: `MATCH (me:Occupation {code: $code})-[s:STEP]->(t:Occupation)
CALL (me, t) {
  MATCH (t)-[n:NEEDS]->(k:Skill) WHERE n.importance >= 2.75
  OPTIONAL MATCH (me)-[m:NEEDS]->(k)
  WITH k, n, CASE WHEN k.name IN $have THEN n.level ELSE coalesce(m.level, 0.0) END AS mine
  WITH k, n, n.level - mine AS deficit
  WHERE deficit > 0
  WITH k, n, deficit ORDER BY deficit * n.importance DESC
  RETURN sum(deficit * n.importance / 5) AS gap,
         [x IN collect(CASE WHEN deficit >= 1 THEN k.name END) WHERE x IS NOT NULL] AS learn
}
CALL (me, t) {
  OPTIONAL MATCH (t)-[u:USES]->(sw:Software) WHERE NOT (me)-[:USES]->(sw)
  WITH sw, u ORDER BY u.inDemand DESC
  RETURN [x IN collect(sw.name) WHERE x IS NOT NULL][0..4] AS tools
}
RETURN t.code AS code, t.title AS title, t.jobZone AS zone, s.climb AS climb,
       round(s.similarity * 100) AS match, round(gap, 1) AS gap, learn[0..5] AS learn, tools
ORDER BY gap
LIMIT 24`,
  },

  neighborhood: {
    needs: 'moves',
    about: 'The network around you: direct moves, and the best moves from each of those.',
    cypher: `MATCH (me:Occupation {code: $code})-[s1:STEP]->(a:Occupation)
WITH me, a, s1 ORDER BY s1.gap LIMIT 14
OPTIONAL MATCH (a)-[s2:STEP]->(b:Occupation) WHERE b <> me
WITH me, a, s1, b, s2 ORDER BY s2.gap
WITH me, a, s1, collect({code: b.code, title: b.title, zone: b.jobZone, gap: s2.gap, climb: s2.climb})[0..3] AS next
RETURN me.code AS center, me.title AS centerTitle, me.jobZone AS centerZone,
       collect({code: a.code, title: a.title, zone: a.jobZone, gap: s1.gap, climb: s1.climb, next: next}) AS ring`,
  },

  routes: {
    needs: 'full',
    about: 'Dream-job ladder: candidate chains over skill-match moves (STEP) and O*NET\'s curated related occupations (RELATED), ranked by the skills each move needs plus how close every stepping stone gets you to the goal.',
    cypher: `MATCH (me:Occupation {code: $from}), (goal:Occupation {code: $to})
MATCH p = SHORTEST 48 (me)-[:STEP|RELATED]->{1,6}(goal)
WITH goal, p, nodes(p) AS ns
WHERE all(x IN ns WHERE single(y IN ns WHERE y = x))
WITH goal, p, ns, reduce(g = 0.0, r IN relationships(p) | g + r.gap) AS hops
CALL (goal, ns) {
  UNWIND ns[1..-1] AS x
  MATCH (goal)-[n:NEEDS]->(k:Skill) WHERE n.importance >= 2.75
  OPTIONAL MATCH (x)-[m:NEEDS]->(k)
  WITH x, sum(CASE WHEN n.level > coalesce(m.level, 0.0)
                   THEN (n.level - coalesce(m.level, 0.0)) * n.importance / 5 ELSE 0.0 END) AS toGoal
  RETURN coalesce(avg(toGoal), 0.0) AS detour
}
WITH [n IN ns | {code: n.code, title: n.title, zone: n.jobZone}] AS rungs,
     [r IN relationships(p) | {gap: r.gap, learn: r.newSkills[0..3], via: type(r)}] AS moves,
     hops, hops + 0.8 * detour + 4 * size(ns) AS score
WITH rungs, min(score) AS score, head(collect(moves)) AS moves, min(hops) AS total
RETURN rungs, moves, round(total, 1) AS total
ORDER BY score
LIMIT 3`,
  },

  keystones: {
    needs: 'skills',
    about: 'Keystone skills: the job-specific skills (not basics like reading or speaking) that unlock the most moves within two steps, weighted toward moves that climb.',
    cypher: `MATCH (me:Occupation {code: $code})-[s:STEP]->(a:Occupation)
OPTIONAL MATCH (a)-[s2:STEP]->(b:Occupation)
WITH me, collect(DISTINCT {t: a, up: s.climb}) + collect(DISTINCT {t: b, up: s.climb + coalesce(s2.climb, 0)}) AS reach
UNWIND reach AS r
WITH me, r.t AS t, max(r.up) AS up WHERE t IS NOT NULL AND t <> me
MATCH (t)-[n:NEEDS]->(k:Skill) WHERE n.importance >= 3.25 AND k.kind <> 'essential' AND NOT k.name IN $have
OPTIONAL MATCH (me)-[m:NEEDS]->(k)
WITH k, t, up, n.level - coalesce(m.level, 0.0) AS deficit
WHERE deficit >= 1
RETURN k.name AS skill, k.kind AS kind, count(DISTINCT t) AS unlocks,
       count(DISTINCT CASE WHEN up > 0 THEN t END) AS upward
ORDER BY upward * 2 + unlocks DESC
LIMIT 6`,
  },

  job: {
    needs: 'full',
    about: 'Details for one occupation, including O*NET\'s own related occupations.',
    cypher: `MATCH (o:Occupation {code: $code})
OPTIONAL MATCH (o)-[r:RELATED]->(rel:Occupation) WHERE r.tier = 'Primary-Short'
WITH o, rel ORDER BY r.rank
RETURN o.title AS title, o.description AS description, o.jobZone AS zone, o.titles[0..8] AS aka,
       collect(rel.title)[0..5] AS related`,
  },

  skills: {
    needs: 'skills',
    about: 'All 68 O*NET skills and knowledge areas, for the "I already have…" picker.',
    cypher: `MATCH (k:Skill) RETURN k.name AS name, k.kind AS kind ORDER BY k.kind, k.name`,
  },

  stats: {
    needs: 'full',
    about: 'What is in the graph.',
    cypher: `MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC`,
  },
};

export const ZONES = {
  1: { short: 'Little prep', long: 'Little or no preparation needed', edu: 'little or no preparation' },
  2: { short: 'Some prep', long: 'Some preparation: high school, short training', edu: 'a high school diploma and short training' },
  3: { short: 'Medium prep', long: 'Medium preparation: vocational training or associate degree', edu: 'vocational training, related experience or an associate degree' },
  4: { short: 'Considerable prep', long: 'Considerable preparation: usually a bachelor\'s degree', edu: 'a bachelor\'s degree' },
  5: { short: 'Extensive prep', long: 'Extensive preparation: graduate degree', edu: 'a graduate degree' },
};

// Everyday words people type, pinned to the occupation they almost always mean. O*NET keeps
// ~40 alternate titles per job in the graph, which can miss the most common one
// (Laborers has no "warehouse" title), and has no popularity signal to rank by.
// Order matters: earlier words win when one query matches several.
const COMMON = [
  ['warehouse worker', '53-7062.00'], ['warehouse associate', '53-7062.00'], ['mover', '53-7062.00'],
  ['stocker', '53-7065.00'], ['forklift operator', '53-7051.00'],
  ['nurse', '29-1141.00'], ['registered nurse', '29-1141.00'], ['rn', '29-1141.00'],
  ['nurse aide', '31-1131.00'], ['nursing assistant', '31-1131.00'], ['cna', '31-1131.00'],
  ['lpn', '29-2061.00'], ['practical nurse', '29-2061.00'],
  ['line cook', '35-2014.00'], ['cook', '35-2014.00'],
  ['server', '35-3031.00'], ['waiter', '35-3031.00'], ['waitress', '35-3031.00'],
  ['cashier', '41-2011.00'], ['retail', '41-2031.00'], ['sales associate', '41-2031.00'],
  ['customer service', '43-4051.00'], ['call center', '43-4051.00'], ['receptionist', '43-4171.00'],
  ['truck driver', '53-3032.00'], ['driver', '53-3032.00'], ['delivery driver', '53-3033.00'],
  ['security guard', '33-9032.00'], ['security officer', '33-9032.00'],
  ['janitor', '37-2011.00'], ['housekeeper', '37-2012.00'], ['caregiver', '31-1122.00'], ['childcare', '39-9011.00'],
  ['electrician', '47-2111.00'], ['plumber', '47-2152.00'], ['mechanic', '49-3023.00'], ['teacher', '25-2021.00'],
];

/** Pins for a lowercased query: everyday words that start with what the person typed. */
export function pinsFor(q) {
  if (q.length < 2) return [];
  const seen = new Set();
  return COMMON.map(([word, code]) => ({ word, code }))
    .filter((p) => (p.word === q || (q.length >= 3 && p.word.startsWith(q))) && !seen.has(p.code) && seen.add(p.code))
    .slice(0, 3).map((p, i) => ({ ...p, i }));
}
