import "server-only";
import * as core from "./core/classes";
import { requireSession } from "./guards";

// Fonctions publiques : l'identité vient toujours de la session (cookie), jamais des arguments.

export const listClasses = async () => core.listClasses(await requireSession());

export const createGymClass = async (input: unknown) => core.createGymClass(await requireSession(), input);

export const updateClass = async (classId: unknown, input: unknown) =>
  core.updateClass(await requireSession(), classId, input);
