function sessionHasData(session) {
  return Boolean(
    session?.updatedAt &&
    (session.cookies?.length ||
      Object.keys(session.localStorage || {}).length ||
      Object.keys(session.sessionStorage || {}).length),
  );
}

function formatSessionCounts(session) {
  return `${session.cookies?.length || 0} cookies, ${Object.keys(session.localStorage || {}).length} local, ${Object.keys(session.sessionStorage || {}).length} session`;
}

function formatSavedCounts(saved) {
  return `${saved.cookies} cookies, ${saved.localStorage} local, ${saved.sessionStorage} session`;
}

function formatDate(value) {
  const date = new Date(value);
  const day = date.getDate();
  const month = date.getMonth() + 1;
  const year = String(date.getFullYear()).slice(-2);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${day}/${month}/${year} ${hours}:${minutes}`;
}
