import { createLink } from "@tanstack/react-router";
import { AuthLink } from "../components/auth/auth-controls.tsx";
import { InlineLink } from "../components/ui/inline-link.tsx";
import { AppLink } from "../components/ui/app-link.tsx";

export const RouterLink = createLink(AppLink);

export const AuthRouterLink = createLink(AuthLink);

export const InlineRouterLink = createLink(InlineLink);
