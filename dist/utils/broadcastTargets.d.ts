import * as os from "node:os";
/** broadcast limité : le système ne l'envoie que sur UNE interface (celle de la route par défaut) */
export declare const LIMITED_BROADCAST = "255.255.255.255";
export interface BroadcastTarget {
    name: string;
    address: string;
    broadcast: string;
}
/**
 * Adresse de broadcast de chaque interface IPv4 active de la machine (ex. 192.168.8.225/22 -> 192.168.11.255).
 * Ignorées : la boucle locale et les liens sans broadcast (/31 et /32, typiquement les VPN).
 */
export declare function listBroadcastTargets(interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>): BroadcastTarget[];
/** aucune IP définie (ni interface, ni adresse de broadcast précise) : la découverte utilise toutes les interfaces */
export declare function usesAllInterfaces(options: {
    interface?: string;
    broadcastAddress?: string;
}): boolean;
