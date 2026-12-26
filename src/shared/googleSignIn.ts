/** Offer a fresh sign-in without forwarding the rejected flow's state or redirects. */
export function googleSignInRecoveryUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://accounts.google.com' || url.username || url.password ||
        !/^\/(?:v\d+\/)?signin\/rejected\/?$/.test(url.pathname)) return null;
    const destination = url.searchParams.get('continue');
    if (destination) {
      try {
        if (new URL(destination).origin === 'https://mail.google.com') return 'https://mail.google.com/';
      } catch { /* A malformed continuation still allows a fresh Google sign-in. */ }
    }
    return 'https://accounts.google.com/';
  } catch {
    return null;
  }
}
