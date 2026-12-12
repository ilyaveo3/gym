import "server-only";
import * as core from "./core/users";
import { requireSession } from "./guards";

// Fonctions publiques : l'identité vient toujours de la session (cookie), jamais des arguments.

export const getUserProfile = async (userId: unknown) => core.getUserProfile(await requireSession(), userId);

export const updateProfile = async (userId: unknown, input: unknown) =>
  core.updateProfile(await requireSession(), userId, input);

export const setUserRole = async (userId: unknown, role: unknown) =>
  core.setUserRole(await requireSession(), userId, role);

export const setUserActive = async (userId: unknown, isActive: unknown) =>
  core.setUserActive(await requireSession(), userId, isActive);

export const searchMembers = async (input: unknown) => core.searchMembers(await requireSession(), input);
