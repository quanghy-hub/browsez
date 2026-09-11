const MEDIA_CANDIDATE_LIMIT = 80;
const MEDIA_CANDIDATE_MAX_AGE_MS = 20 * 60 * 1000;

export const mediaCandidatesByTab = new Map();

export function getMediaKind(url = "", type = "") {
  const lower = url.toLowerCase();
  if (
    lower.includes(".m3u8") ||
    lower.includes("application/vnd.apple.mpegurl")
  )
    return "hls";
  if (lower.includes(".mpd") || lower.includes("dash")) return "dash";
  if (
    lower.includes(".mp4") ||
    lower.includes(".m4v") ||
    lower.includes(".mov") ||
    lower.includes(".webm") ||
    lower.includes("videoplayback") ||
    lower.includes("mime=video") ||
    lower.includes("mime_type=video") ||
    type === "media"
  ) {
    return "video";
  }
  return "";
}

export function scoreCandidate(candidate) {
  const url = candidate.url.toLowerCase();
  let score = 0;
  if (candidate.kind === "hls") score += 100;
  if (candidate.kind === "dash") score += 95;
  if (candidate.kind === "video") score += 55;
  if (url.includes("master")) score += 16;
  if (url.includes("index")) score += 12;
  if (url.includes("playlist")) score += 10;
  if (url.includes("manifest")) score += 10;
  if (url.includes("m3u8")) score += 8;
  if (url.includes("mpd")) score += 8;
  if (url.includes("audio")) score -= 18;
  if (url.includes("subtitle") || url.includes("caption")) score -= 25;
  if (url.startsWith("blob:") || url.startsWith("data:")) score -= 100;
  return score;
}

export function normalizeCandidate(candidate) {
  if (!candidate || !candidate.url) return null;
  const kind =
    candidate.kind || getMediaKind(candidate.url, candidate.type || "");
  if (!kind) return null;
  if (candidate.url.startsWith("blob:") || candidate.url.startsWith("data:"))
    return null;
  return {
    url: candidate.url,
    kind,
    source: candidate.source || "unknown",
    pageUrl: candidate.pageUrl || "",
    time: candidate.time || Date.now(),
  };
}

export function rememberMediaCandidate(tabId, rawCandidate) {
  if (tabId == null || tabId < 0) return;
  const candidate = normalizeCandidate(rawCandidate);
  if (!candidate) return;

  const now = Date.now();
  const current = mediaCandidatesByTab.get(tabId) || [];
  const fresh = current.filter(
    (item) => now - item.time < MEDIA_CANDIDATE_MAX_AGE_MS,
  );
  const existingIndex = fresh.findIndex((item) => item.url === candidate.url);

  if (existingIndex >= 0) {
    fresh[existingIndex] = { ...fresh[existingIndex], ...candidate, time: now };
  } else {
    fresh.unshift({ ...candidate, time: now });
  }

  fresh.sort(
    (a, b) => scoreCandidate(b) - scoreCandidate(a) || b.time - a.time,
  );
  mediaCandidatesByTab.set(tabId, fresh.slice(0, MEDIA_CANDIDATE_LIMIT));
}

export function getTabCandidates(tabId) {
  const now = Date.now();
  const fresh = (mediaCandidatesByTab.get(tabId) || [])
    .filter((item) => now - item.time < MEDIA_CANDIDATE_MAX_AGE_MS)
    .sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || b.time - a.time);
  mediaCandidatesByTab.set(tabId, fresh);
  return fresh;
}

export function clearTabCandidates(tabId) {
  mediaCandidatesByTab.delete(tabId);
}
