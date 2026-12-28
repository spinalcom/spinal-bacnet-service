import * as os from "node:os";

/** broadcast limité : le système ne l'envoie que sur UNE interface (celle de la route par défaut) */
export const LIMITED_BROADCAST = "255.255.255.255";

export interface BroadcastTarget {
	name: string;
	address: string;
	broadcast: string;
}

/**
 * Adresse de broadcast de chaque interface IPv4 active de la machine (ex. 192.168.8.225/22 -> 192.168.11.255).
 * Ignorées : la boucle locale et les liens sans broadcast (/31 et /32, typiquement les VPN).
 */
export function listBroadcastTargets(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): BroadcastTarget[] {
	const targets = new Map<string, BroadcastTarget>();

	for (const [name, infos] of Object.entries(interfaces)) {
		for (const info of infos || []) {
			if (info.internal || info.family !== "IPv4") continue;

			const mask = info.netmask.split(".").map(Number);
			if (mask[3] >= 254) continue; // /31 ou /32

			const broadcast = info.address
				.split(".")
				.map((byte, i) => (Number(byte) | (~mask[i] & 255)))
				.join(".");
			if (!targets.has(broadcast)) targets.set(broadcast, { name, address: info.address, broadcast });
		}
	}

	return Array.from(targets.values());
}

/** aucune IP définie (ni interface, ni adresse de broadcast précise) : la découverte utilise toutes les interfaces */
export function usesAllInterfaces(options: { interface?: string; broadcastAddress?: string }): boolean {
	const iface = options.interface?.trim();
	const broadcast = options.broadcastAddress?.trim();
	return (!iface || iface === "0.0.0.0") && (!broadcast || broadcast === LIMITED_BROADCAST);
}
