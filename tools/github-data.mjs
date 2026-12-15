#!/usr/bin/env node
// Writes data/github.json for the GitHub activity section of the portfolio:
// profile basics, last year's contribution calendar, own public repos, and a
// short feed of recent public activity.
//
//   GITHUB_TOKEN=... node tools/github-data.mjs
//
// Node 20+, no dependencies. If the token is missing or any request fails,
// the previous data/github.json is left untouched and the script exits 0, so
// a refresh can never break a deploy. Only fields the page renders are kept.
//
// The overall approach (GraphQL calendar + REST data, keep-old-file on
// failure) follows tools/prof.mjs from github.com/bedeaf/blog,
// MIT License, Copyright (c) bedeaf. This file is a rewrite, not a copy.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const USER = 'kadam-x';
const API = 'https://api.github.com';
const OUT = fileURLToPath(new URL('../data/github.json', import.meta.url));
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';

const CALENDAR_QUERY = `query($login: String!) {
  user(login: $login) {
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`;

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

async function request(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${TOKEN}`,
      'User-Agent': 'portfolio-github-data',
      'X-GitHub-Api-Version': '2022-11-28',
      ...init.headers,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

const rest = (path, params = {}) => request(`${API}/${path}?${new URLSearchParams(params)}`);

async function graphql(query, variables) {
  const body = await request(`${API}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (body.errors?.length) throw new Error(body.errors[0].message);
  return body.data;
}

// Days are stored as one count array plus a level string ("0012…") starting
// at `start`, which keeps the file small. Summary numbers are precomputed.
function shapeCalendar(cal) {
  const days = cal.weeks.flatMap((w) => w.contributionDays);
  if (!days.length) throw new Error('empty contribution calendar');
  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d.contributionCount > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return {
    start: days[0].date,
    total: cal.totalContributions,
    active: days.filter((d) => d.contributionCount > 0).length,
    longest_streak: longest,
    levels: days.map((d) => LEVELS[d.contributionLevel] ?? 0).join(''),
    counts: days.map((d) => d.contributionCount),
  };
}

function shapeRepo(r) {
  return {
    name: r.name,
    url: r.html_url,
    description: r.description || '',
    language: r.language || '',
    stars: r.stargazers_count,
    pushed_at: r.pushed_at,
    topics: r.topics || [],
  };
}

// Recent public activity from the events API (it only keeps ~90 days).
// Events of one kind in one repo on one day collapse into a single row, so a
// burst of releases or pushes reads as "9 releases" instead of nine lines.
// Own repositories that are no longer public are skipped entirely: the events
// API still names repos that have since been made private.
const ACTIVITY_LIMIT = 15;
const NO_COMMIT = /^0+$/;

function eventKind(e) {
  const p = e.payload || {};
  switch (e.type) {
    case 'PushEvent':
      return { kind: 'push', key: p.ref };
    case 'ReleaseEvent':
      return p.action === 'published' && !p.release?.draft ? { kind: 'release' } : null;
    case 'CreateEvent':
      return p.ref_type === 'repository' ? { kind: 'new repo' } : null;
    case 'PublicEvent':
      return { kind: 'public' };
    case 'WatchEvent':
      return { kind: 'star' };
    case 'ForkEvent':
      return { kind: 'fork' };
    case 'PullRequestEvent': {
      const pr = p.pull_request || {};
      if (p.action === 'opened') return { kind: 'pr', key: pr.number, state: 'opened' };
      if (p.action === 'closed' && pr.merged) return { kind: 'pr', key: pr.number, state: 'merged' };
      return null;
    }
    case 'IssuesEvent':
      return ['opened', 'closed'].includes(p.action) ? { kind: 'issue', key: p.issue?.number, state: p.action } : null;
    default:
      return null;
  }
}

async function shapePush(repo, events) {
  // events: newest first. Compare from before the oldest push to the newest head.
  const head = events[0].payload.head;
  const base = events.at(-1).payload.before;
  const branch = String(events[0].payload.ref || '').replace(/^refs\/heads\//, '');
  const row = { kind: 'push', repo, branch, count: events.length, unit: 'push', url: `https://github.com/${repo}/commits/${branch}` };
  try {
    if (base && !NO_COMMIT.test(base)) {
      const cmp = await rest(`repos/${repo}/compare/${base}...${head}`);
      if (cmp.total_commits > 0 && cmp.commits?.length) {
        return { ...row, count: cmp.total_commits, unit: 'commit', url: cmp.html_url,
                 title: cmp.commits.at(-1).commit.message.split('\n')[0] };
      }
    }
    const commit = await rest(`repos/${repo}/commits/${head}`);
    return { ...row, title: commit.commit.message.split('\n')[0], url: commit.html_url };
  } catch {
    return row; // force-pushed or gone: keep the push count, no message
  }
}

function shapeOther(kind, repo, events) {
  const latest = events[0];
  const p = latest.payload || {};
  const repoUrl = `https://github.com/${repo}`;
  const row = { kind, repo, count: events.length };
  switch (kind) {
    case 'release':
      return { ...row, title: p.release.name || p.release.tag_name, url: p.release.html_url };
    case 'pr':
      return { ...row, state: eventKind(latest).state, number: p.pull_request.number,
               title: p.pull_request.title, url: p.pull_request.html_url };
    case 'issue':
      return { ...row, state: p.action, number: p.issue.number, title: p.issue.title, url: p.issue.html_url };
    case 'fork':
      return { ...row, title: p.forkee?.full_name || repo, url: p.forkee?.html_url || repoUrl };
    default: // new repo, public, star
      return { ...row, title: repo, url: repoUrl };
  }
}

async function fetchActivity(publicOwn) {
  const events = [];
  for (let page = 1; page <= 3; page++) {
    const batch = await rest(`users/${USER}/events/public`, { per_page: 100, page });
    events.push(...batch);
    if (batch.length < 100) break;
  }

  const groups = new Map();
  for (const e of events.sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const repo = e.repo?.name;
    if (!repo) continue;
    const own = repo.split('/')[0].toLowerCase() === USER.toLowerCase();
    if (own && !publicOwn.has(repo.toLowerCase())) continue;
    const k = eventKind(e);
    if (!k) continue;
    const id = [k.kind, repo, k.key ?? '', e.created_at.slice(0, 10)].join('|');
    if (!groups.has(id)) groups.set(id, { kind: k.kind, repo, events: [] });
    groups.get(id).events.push(e);
  }

  const rows = [];
  for (const g of [...groups.values()].slice(0, ACTIVITY_LIMIT)) {
    const row = g.kind === 'push' ? await shapePush(g.repo, g.events) : shapeOther(g.kind, g.repo, g.events);
    rows.push({ ...row, date: g.events[0].created_at });
  }
  return rows;
}

async function fetchAll() {
  const user = await rest(`users/${USER}`);
  const { user: gqlUser } = await graphql(CALENDAR_QUERY, { login: USER });
  if (!gqlUser) throw new Error(`no such user: ${USER}`);

  const ownRepos = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await rest(`users/${USER}/repos`, { type: 'owner', sort: 'pushed', per_page: 100, page });
    ownRepos.push(...batch);
    if (batch.length < 100) break;
  }
  const publicOwn = new Set(ownRepos.filter((r) => !r.private).map((r) => r.full_name.toLowerCase()));

  return {
    profile: { login: user.login, name: user.name || user.login, url: user.html_url },
    calendar: shapeCalendar(gqlUser.contributionsCollection.contributionCalendar),
    repos: ownRepos
      .filter((r) => !r.fork && !r.archived && !r.private)
      .sort((a, b) => b.pushed_at.localeCompare(a.pushed_at))
      .map(shapeRepo),
    activity: await fetchActivity(publicOwn),
  };
}

async function readPrevious() {
  try {
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  const previous = await readPrevious();
  const keep = previous ? 'keeping the previous data/github.json' : 'no data/github.json yet; the section stays hidden';

  if (!TOKEN) {
    console.warn(`github-data: GITHUB_TOKEN is not set; ${keep}`);
    return;
  }

  let data;
  try {
    data = await fetchAll();
  } catch (err) {
    console.warn(`github-data: fetch failed (${String(err.message).split('\n')[0]}); ${keep}`);
    return;
  }

  // Reuse the old timestamp when nothing else changed, so the scheduled
  // workflow only commits when the data actually moved.
  if (previous) {
    const { generated, ...old } = previous;
    if (JSON.stringify(old) === JSON.stringify(data)) {
      console.log('github-data: no changes');
      return;
    }
  }

  const out = { generated: new Date().toISOString(), ...data };
  await mkdir(fileURLToPath(new URL('../data/', import.meta.url)), { recursive: true });
  // Pretty-printed, but the long per-day counts array stays on one line.
  const json = JSON.stringify(out, null, 2).replace(/"counts": \[[\s\d,]*\]/, (m) => m.replace(/\s+/g, ''));
  await writeFile(`${OUT}.tmp`, json + '\n');
  await rename(`${OUT}.tmp`, OUT);
  console.log(
    `github-data: ${out.calendar.total} contributions, ${out.repos.length} repos, ` +
      `${out.activity.length} activity rows`,
  );
}


try {
  await main();
} catch (err) {
  // Writing the file itself failed; still never fail the job.
  console.warn(`github-data: ${err.message}`);
}
