import { createLink } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { AuthLink } from "../components/auth/auth-controls.tsx";
import { InlineLink } from "../components/ui/inline-link.tsx";

export const RouterLink = createLink(UI.Link);

export const AuthRouterLink = createLink(AuthLink);

export const InlineRouterLink = createLink(InlineLink);
