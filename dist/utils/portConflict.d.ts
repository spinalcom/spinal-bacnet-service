export interface PortConflict {
    /** inode du socket (identifiant dans /proc/net/udp) */
    inode: string;
    /** processus propriétaire, s'il est lisible (même utilisateur) */
    pid?: number;
    command?: string;
}
export interface PortConflictOptions {
    procRoot?: string;
    selfPid?: number;
}
/** inodes des sockets UDP liés au port, d'après le contenu de /proc/net/udp ou /proc/net/udp6 */
export declare function parseProcNetUdp(text: string, port: number): string[];
/**
 * Sockets UDP du port ouverts par d'autres processus que celui-ci.
 * Liste vide hors Linux, ou si /proc est illisible : l'avertissement n'est qu'une aide au diagnostic.
 */
export declare function findPortConflicts(port: number, options?: PortConflictOptions): Promise<PortConflict[]>;
export declare function portConflictMessage(port: number, conflicts: PortConflict[]): string;
/**
 * Vérification répétée : un avertissement à chaque nouveau conflit (pas de répétition tant qu'il dure),
 * et un message quand le port n'est plus partagé.
 */
export declare function createPortConflictWatch(port: number, options?: PortConflictOptions & {
    log?: (message: string) => void;
}): {
    check(): Promise<PortConflict[]>;
};
/**
 * Surveille le port BACnet du service : au démarrage puis toutes les `BACNET_PORT_CHECK_MS` ms (60 s par défaut, 0 = jamais).
 * Ne fait rien hors Linux.
 */
export declare function startPortConflictWatch(port: number): void;
