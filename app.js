function initEmailCopy() {
  document.querySelectorAll(".email-copy").forEach((btn) => {
    const hint = btn.parentElement?.querySelector(".copy-hint");
    const originalHint = hint?.textContent ?? "(click to copy)";
    let resetTimeout;

    btn.addEventListener("click", async () => {
      const email = btn.getAttribute("data-email");
      if (!email) return;

      try {
        await navigator.clipboard.writeText(email);
      } catch {
        const textarea = document.createElement("textarea");
        textarea.value = email;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }

      if (hint) {
        clearTimeout(resetTimeout);
        hint.textContent = "copied to clipboard";
        hint.classList.add("copied");
        resetTimeout = setTimeout(() => {
          hint.textContent = originalHint;
          hint.classList.remove("copied");
        }, 1500);
      }
    });
  });
}

function initEntries() {
  const reducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;

  document.querySelectorAll(".project-entry").forEach((entry) => {
    const summary = entry.querySelector(":scope > summary");
    const collapse = entry.querySelector(":scope > .entry-collapse");
    const body = collapse?.querySelector(":scope > .entry-body");
    if (!summary || !collapse || !body) return;

    let expanded = entry.open;
    let cancel = null;

    function setOpen(open) {
      cancel?.();
      cancel = null;
      entry.open = open;
      collapse.style.height = open ? "auto" : "0px";
    }

    function animate(from, to, done) {
      cancel?.();
      collapse.style.transition = "none";
      collapse.style.height = `${from}px`;
      void collapse.offsetHeight;
      collapse.style.transition = `height var(--entry-duration) var(--entry-ease)`;
      collapse.style.height = `${to}px`;

      let ended = false;
      const onEnd = (event) => {
        if (event.target !== collapse || event.propertyName !== "height") return;
        ended = true;
        cancel = null;
        collapse.removeEventListener("transitionend", onEnd);
        done();
      };

      collapse.addEventListener("transitionend", onEnd);
      cancel = () => {
        if (ended) return;
        ended = true;
        collapse.removeEventListener("transitionend", onEnd);
      };
    }

    // Closing keeps entry.open true for the duration so the browser keeps the
    // content rendered; it is only cleared once the panel has finished
    // collapsing. Without this the content is hidden before it can animate.
    summary.addEventListener("click", (event) => {
      event.preventDefault();
      expanded = !expanded;

      if (reducedMotion) {
        setOpen(expanded);
        return;
      }

      const from = collapse.getBoundingClientRect().height;

      if (expanded) {
        entry.open = true;
        animate(from, body.scrollHeight, () => {
          collapse.style.transition = "none";
          collapse.style.height = "auto";
        });
      } else {
        animate(from, 0, () => {
          collapse.style.transition = "none";
          collapse.style.height = "0px";
          entry.open = false;
        });
      }
    });
  });
}

// Each top-level section is its own "page", picked by the URL hash
// (#about, #projects, #github). Without JS every section simply shows.
let githubAvailable = true;

function currentView() {
  const name = location.hash.slice(1);
  const view = name ? document.getElementById(name) : null;
  if (!view?.hasAttribute("data-view")) return "about";
  if (name === "github" && !githubAvailable) return "about";
  return name;
}

function showView({ scroll = false } = {}) {
  const name = currentView();
  document.querySelectorAll("[data-view]").forEach((view) => {
    view.hidden = view.id !== name;
  });
  document.querySelectorAll(".site-nav a").forEach((link) => {
    if (link.getAttribute("href") === `#${name}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  if (scroll) window.scrollTo(0, 0);
}

function initViews() {
  showView();
  window.addEventListener("hashchange", () => showView({ scroll: true }));
}

// Called when data/github.json is missing or unusable: drop the page and its
// nav link quietly, and leave #github if that is where the visitor landed.
function hideGitHub() {
  githubAvailable = false;
  document.querySelector("[data-nav-github]")?.closest("li")?.remove();
  document.getElementById("github")?.remove();
  showView();
}

// GitHub activity: renders data/github.json (written daily by
// tools/github-data.mjs) into #github. Any problem removes the page.
const fmtDate = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const fmtDay = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const fmtMonth = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
const fmtRelative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "style") el.style.cssText = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function relativeTime(iso) {
  const seconds = (Date.parse(iso) - Date.now()) / 1000;
  const units = [
    ["year", 31536000],
    ["month", 2592000],
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      return fmtRelative.format(Math.round(seconds / size), unit);
    }
  }
  return "just now";
}

const timeEl = (iso, text) => h("time", { datetime: iso }, text);

function heading(text, meta) {
  return h("h3", { class: "gh-h" }, text, meta && h("span", { class: "gh-h-meta" }, meta));
}

function tagList(tags) {
  if (!tags?.length) return null;
  return h(
    "span",
    { class: "tags", role: "list", "aria-label": "Topics" },
    tags.map((t) => h("span", { class: "tag", role: "listitem" }, t)),
  );
}

function renderCalendar(cal) {
  const counts = cal.counts;
  const levels = cal.levels;
  if (!counts?.length || levels?.length !== counts.length) return null;

  const start = Date.parse(`${cal.start}T00:00:00Z`);
  const dayIso = (i) => new Date(start + i * 86400000).toISOString().slice(0, 10);
  const pad = new Date(start).getUTCDay(); // columns start on Sunday
  const weekOf = (i) => Math.floor((pad + i) / 7);
  const weeks = weekOf(counts.length - 1) + 1;

  // Label the week column in which each month starts; drop labels that would
  // collide (a partial first month gives way to the next one).
  const months = [];
  counts.forEach((_, i) => {
    const iso = dayIso(i);
    if (i !== 0 && !iso.endsWith("-01")) return;
    const week = weekOf(i);
    const last = months.at(-1);
    if (last && week - last.week < 3) {
      if (last.week !== 0) return;
      months.pop();
    }
    months.push({ week, iso });
  });

  const weekdays = ["", "Mon", "", "Wed", "", "Fri", ""];
  const cells = [
    ...weekdays.map((d) => h("span", {}, d)),
    ...Array.from({ length: pad }, () => h("i", { class: "gh-pad" })),
    ...counts.map((n, i) =>
      h("i", {
        class: `l${levels[i]}`,
        title: `${plural(n, "contribution")} on ${fmtDay.format(Date.parse(dayIso(i)))}`,
      }),
    ),
  ];

  const summary =
    `${plural(cal.total, "contribution")} in the last year, ` +
    `${plural(cal.active, "active day")}, longest streak ${plural(cal.longest_streak, "day")}`;

  const scroller = h(
    "div",
    { class: "gh-cal-scroll" },
    h(
      "div",
      { class: "gh-cal-inner", style: `--weeks: ${weeks}` },
      h(
        "div",
        { class: "gh-months", "aria-hidden": "true" },
        months.map((m) =>
          h("span", { style: `grid-column: ${m.week + 2}` }, fmtMonth.format(Date.parse(m.iso))),
        ),
      ),
      h("div", { class: "gh-cal", role: "img", "aria-label": summary }, cells),
    ),
  );

  const stat = (label, value) => h("div", {}, h("dt", {}, label), h("dd", {}, value));

  return h(
    "section",
    { "aria-labelledby": "gh-cal-h" },
    h("h3", { class: "gh-h", id: "gh-cal-h" }, "Contributions", h("span", { class: "gh-h-meta" }, "last 12 months")),
    h(
      "div",
      { class: "gh-card" },
      h(
        "dl",
        { class: "gh-stats" },
        stat("Contributions", cal.total.toLocaleString("en")),
        stat("Active days", String(cal.active)),
        stat("Longest streak", plural(cal.longest_streak, "day")),
      ),
      scroller,
      h(
        "div",
        { class: "gh-cal-foot" },
        h(
          "p",
          { class: "gh-legend", "aria-hidden": "true" },
          h("span", {}, "Less"),
          [0, 1, 2, 3, 4].map((l) => h("i", { class: `l${l}` })),
          h("span", {}, "More"),
        ),
      ),
    ),
  );
}

function renderRepos(repos) {
  if (!repos?.length) return null;
  return h(
    "section",
    {},
    heading("Repositories", `${repos.length} public`),
    h(
      "ul",
      { class: "gh-list" },
      repos.map((r) => {
        const meta = [r.language, `★ ${r.stars}`].filter(Boolean).join(" · ");
        return h(
          "li",
          { class: "gh-row" },
          h(
            "div",
            { class: "gh-row-head" },
            h("a", { class: "gh-title", href: r.url, target: "_blank", rel: "noopener noreferrer" }, r.name),
            h("span", { class: "gh-meta" }, `${meta} · updated `, timeEl(r.pushed_at, relativeTime(r.pushed_at))),
          ),
          r.description && h("p", { class: "gh-desc" }, r.description),
          tagList(r.topics),
        );
      }),
    ),
  );
}

const fmtShort = new Intl.DateTimeFormat("en", { day: "numeric", month: "short" });

// One line of context under each activity title.
function activityDetail(item) {
  const repo = item.repo.split("/").pop();
  switch (item.kind) {
    case "push":
      return `${plural(item.count, item.unit || "push")} to ${repo}${item.branch ? ` · ${item.branch}` : ""}`;
    case "release":
      return item.count > 1 ? `${item.count} releases in ${repo}` : `release in ${repo}`;
    case "pr":
    case "issue":
      return `${item.state} #${item.number} in ${item.repo}`;
    case "new repo":
      return "created repository";
    case "public":
      return "made public";
    case "star":
      return "starred";
    case "fork":
      return `forked from ${item.repo}`;
    default:
      return item.repo;
  }
}

function renderActivity(items) {
  if (!items?.length) return null;
  const year = new Date().getFullYear();
  return h(
    "section",
    {},
    heading("Recent activity", "last 90 days"),
    h(
      "ul",
      { class: "gh-feed" },
      items.map((item) => {
        const when = Date.parse(item.date);
        const label = new Date(when).getFullYear() === year ? fmtShort.format(when) : fmtDate.format(when);
        return h(
          "li",
          { class: "gh-item" },
          h("span", { class: `badge${item.kind === "release" ? " badge--strong" : ""}` }, item.kind),
          h("a", { class: "gh-title", href: item.url, target: "_blank", rel: "noopener noreferrer" }, item.title || item.repo),
          h("span", { class: "gh-ref" }, activityDetail(item)),
          timeEl(item.date, label),
        );
      }),
    ),
  );
}

async function initGitHub() {
  const section = document.getElementById("github");
  const root = section?.querySelector("[data-github]");
  if (!section || !root) return;

  let data;
  try {
    const res = await fetch("data/github.json", { cache: "no-cache" });
    if (!res.ok) return hideGitHub();
    data = await res.json();
  } catch {
    return hideGitHub();
  }
  if (!data || typeof data !== "object") return hideGitHub();

  try {
    const parts = [
      data.calendar && renderCalendar(data.calendar),
      renderRepos(data.repos),
      renderActivity(data.activity),
    ].filter(Boolean);
    if (!parts.length) return hideGitHub();

    if (data.generated) {
      parts.push(
        h(
          "p",
          { class: "gh-updated" },
          "Updated ",
          timeEl(data.generated, fmtDate.format(Date.parse(data.generated))),
          " from ",
          h("a", { href: data.profile?.url || "https://github.com/kadam-x", target: "_blank", rel: "noopener noreferrer" }, "GitHub"),
        ),
      );
    }

    root.replaceChildren(...parts);
  } catch {
    return hideGitHub();
  }

  // Narrow screens scroll the calendar; open it on the most recent weeks.
  // The page may be hidden right now, so do it whenever it becomes visible.
  const scroller = root.querySelector(".gh-cal-scroll");
  if (!scroller) return;
  const toLatest = () => {
    if (!section.hidden) scroller.scrollLeft = scroller.scrollWidth;
  };
  toLatest();
  window.addEventListener("hashchange", toLatest);
}

function initYear() {
  document.querySelectorAll("[data-year]").forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });
}

function init() {
  initEmailCopy();
  initEntries();
  initViews();
  initYear();
  initGitHub();
}

init();