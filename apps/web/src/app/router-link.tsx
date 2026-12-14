import { createLink } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { AuthLink } from "../components/auth/auth-controls.tsx";

export const RouterLink = createLink(UI.Link);

export const AuthRouterLink = createLink(AuthLink);
