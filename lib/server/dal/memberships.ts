import "server-only";
import * as core from "./core/memberships";
import { requireSession } from "./guards";

// Fonctions publiques : l'identité vient toujours de la session (cookie), jamais des arguments.

export const listMemberships = async (userId: unknown) => core.listMemberships(await requireSession(), userId);

export const createMembership = async (input: unknown) => core.createMembership(await requireSession(), input);

export const updateMembershipStatus = async (membershipId: unknown, status: unknown) =>
  core.updateMembershipStatus(await requireSession(), membershipId, status);
