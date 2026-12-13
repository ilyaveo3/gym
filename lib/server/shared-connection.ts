export type ConnectionSlot<T> = { current?: Promise<T> };

/**
 * Connexion partagée par tout le processus. Un échec n'est pas mémorisé :
 * l'appel suivant retente, au lieu de renvoyer le même rejet jusqu'au redémarrage.
 */
export function sharedConnection<T>(slot: ConnectionSlot<T>, connect: () => Promise<T>): Promise<T> {
  if (!slot.current) {
    const pending = connect();
    slot.current = pending;
    pending.catch(() => {
      if (slot.current === pending) slot.current = undefined;
    });
  }
  return slot.current;
}
