import { useRouter } from "@tanstack/react-router";
import { SIGN_IN_PATH } from "./auth-paths.ts";
import { rememberReturnTo, safeSessionStorage } from "./auth-return.ts";
import { useSessionController } from "./session-context.tsx";

/**
 * Returns the handler for accounts with no password to re-prove: it records
 * `returnTo` as the post-sign-in destination, ends the session, and opens
 * sign-in. No session is created from a signed-in page.
 */
export function useSignOutThenSignIn(returnTo: string): () => void {
  const session = useSessionController();
  const router = useRouter();
  return () => {
    const target = new URL(returnTo, "https://return-path.invalid");
    rememberReturnTo(
      { pathname: target.pathname, search: target.search, hash: target.hash },
      safeSessionStorage(),
    );
    void session.signOut().then(() => router.history.push(SIGN_IN_PATH));
  };
}
