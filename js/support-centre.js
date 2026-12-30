const searchForm = document.getElementById("searchForm");
const search = document.getElementById("search");
const answersTitle = document.getElementById("answers-title");
const searchStatus = document.getElementById("search-status");
const clearSearchButton = document.getElementById("clear-search");
const empty = document.getElementById("empty");
const stopWords = new Set([
  "a", "an", "and", "are", "can", "do", "does", "for", "how", "i", "in", "is", "it", "my",
  "not", "of", "our", "the", "to", "we", "what", "when", "where", "why", "with",
]);

function words(text) {
  return (text.toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['’]/g, "")
    .replace(/\bcant\b/g, "cannot")
    .match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(word => word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
}

const groups = Array.from(document.querySelectorAll(".article-group"), group => ({
  group,
  articles: Array.from(group.querySelectorAll("details"), article => ({
    article,
    terms: new Set(words([group.querySelector("h3").textContent, article.textContent, article.dataset.keywords].join(" "))),
  })),
}));

function filterArticles() {
  const query = words(search.value).filter(word => !stopWords.has(word));
  const searching = query.length > 0;
  const matches = [];
  for (const { group, articles } of groups) {
    let groupMatches = 0;
    for (const { article, terms } of articles) {
      const matchesQuery = query.every(word => terms.has(word));
      article.hidden = !matchesQuery;
      if (matchesQuery) {
        matches.push(article);
        groupMatches++;
      }
    }
    group.hidden = groupMatches === 0;
  }
  answersTitle.textContent = searching ? "Search results" : "Help articles";
  searchStatus.textContent = searching
    ? `${matches.length} ${matches.length === 1 ? "article" : "articles"} found`
    : "";
  clearSearchButton.hidden = !searching;
  empty.hidden = !searching || matches.length !== 0;
  return matches;
}

function clearSearch() {
  if (!search.value) return;
  search.value = "";
  filterArticles();
}

searchForm.hidden = false;
search.addEventListener("input", filterArticles);
searchForm.addEventListener("submit", event => {
  event.preventDefault();
  const matches = filterArticles();
  if (matches.length === 1) matches[0].open = true;
  answersTitle.focus({ preventScroll: true });
  answersTitle.scrollIntoView({ block: "start" });
});
clearSearchButton.addEventListener("click", () => {
  clearSearch();
  search.focus();
});

function revealTarget(target) {
  if (target.closest(".article-group") || target.id === "topics-title") clearSearch();
  if (target.matches("details")) target.open = true;
}

document.addEventListener("click", event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = document.getElementById(link.hash.slice(1));
  if (!target) return;
  revealTarget(target);
  const title = target.matches("h2, h3, main") ? target : target.querySelector("summary, h2, h3");
  title?.focus({ preventScroll: true });
});

function followHash() {
  const target = document.getElementById(location.hash.slice(1));
  if (!target) return;
  revealTarget(target);
}
window.addEventListener("hashchange", followHash);
followHash();

const form = document.getElementById("supportForm");
const send = form.querySelector("button[type='submit']");
const feedback = document.getElementById("feedback");

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (send.disabled) return;

  send.disabled = true;
  send.textContent = "Sending…";
  feedback.textContent = "Sending your request…";
  feedback.dataset.state = "pending";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(new FormData(form)),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Support request failed with HTTP ${response.status}`);
    form.reset();
    feedback.textContent = "Request received. We’ll reply by email.";
    feedback.dataset.state = "success";
  } catch {
    feedback.textContent = "We couldn’t confirm your request. Your message is still here. Try again, or use the email or phone link in Contact support.";
    feedback.dataset.state = "error";
  } finally {
    clearTimeout(timeout);
    send.disabled = false;
    send.textContent = "Send request";
  }
});
