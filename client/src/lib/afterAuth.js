/** Where to go once a guest page (sign up) has signed the user in. Read once. */
let target = null;

export function setAfterAuth(path) {
  target = path;
}

export function takeAfterAuth() {
  const t = target;
  // Cleared after the current render (React may render the guard twice in development).
  if (t) setTimeout(() => (target = null), 0);
  return t;
}
