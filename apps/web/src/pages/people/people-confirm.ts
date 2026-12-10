import type {
  AccessBindingRecord,
  Invitation,
  Membership,
} from "../../api/access-client.ts";
import type { Role } from "./people-shared.ts";

export type PeopleConfirm =
  | { kind: "removeMember"; membership: Membership; name: string }
  | { kind: "cancelInvitation"; invitation: Invitation }
  | { kind: "removeBinding"; binding: AccessBindingRecord; name: string }
  | { kind: "revokeClient"; id: string; name: string }
  | { kind: "changeOwnRole"; membership: Membership; role: Role };
