import { Redirect, type Href } from "expo-router";
import { useAuth } from "@/context/AuthContext";

/**
 * Entry route. Google sign-in (web) lands here with `?auth_code=…`; the
 * one-time code is redeemed by AuthProvider during initialisation (AuthGate
 * shows a spinner until then), so this route only routes by the settled state.
 */
export default function Index() {
  const { token: activeToken, postLoginPath } = useAuth();
  if (activeToken) {
    // postLoginPath is a same-app relative path validated by parseAuthSession.
    return <Redirect href={(postLoginPath || "/(tabs)/dashboard") as Href} />;
  }
  return <Redirect href="/(auth)/login" />;
}
