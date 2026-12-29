/*
 * Port BACnet partagé avec un autre programme de la machine.
 *
 * Beaucoup d'automates répondent toujours sur le port 47808, quel que soit le port qui les interroge.
 * Si deux programmes l'ouvrent (option reuseAddr), le système ne remet chaque réponse qu'à l'un des deux :
 * l'autre attend en vain et ses lectures finissent en ERR_TIMEOUT, sans autre indice.
 * Ce module repère ces autres programmes (Linux, via /proc) pour l'écrire dans le journal du service.
 */
import { promises as fs } from "fs";
import { join } from "path";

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
export function parseProcNetUdp(text: string, port: number): string[] {
	const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
	const inodes: string[] = [];
	for (const raw of text.split("\n").slice(1)) {
		const fields = raw.trim().split(/\s+/);
		if (fields.length < 10) continue;
		const local = fields[1];
		if (local.slice(local.lastIndexOf(":") + 1).toUpperCase() === hexPort && fields[9] !== "0") inodes.push(fields[9]);
	}
	return inodes;
}

async function readText(path: string): Promise<string> {
	try {
		return await fs.readFile(path, "utf8");
	} catch (e) {
		return "";
	}
}

/** processus propriétaire de chaque inode recherché (seuls les processus lisibles sont parcourus) */
async function socketOwners(procRoot: string, wanted: Set<string>): Promise<Map<string, { pid: number; command: string }>> {
	const owners = new Map<string, { pid: number; command: string }>();
	let entries: string[] = [];
	try {
		entries = await fs.readdir(procRoot);
	} catch (e) {
		return owners;
	}
	for (const entry of entries) {
		if (!/^\d+$/.test(entry) || owners.size === wanted.size) continue;
		let fds: string[] = [];
		try {
			fds = await fs.readdir(join(procRoot, entry, "fd"));
		} catch (e) {
			continue; // processus d'un autre utilisateur, ou terminé
		}
		for (const fd of fds) {
			let target = "";
			try {
				target = await fs.readlink(join(procRoot, entry, "fd", fd));
			} catch (e) {
				continue;
			}
			const m = /^socket:\[(\d+)\]$/.exec(target);
			if (!m || !wanted.has(m[1]) || owners.has(m[1])) continue;
			const command = (await readText(join(procRoot, entry, "cmdline"))).split("\0").filter(Boolean).join(" ");
			owners.set(m[1], { pid: Number(entry), command });
		}
	}
	return owners;
}

/**
 * Sockets UDP du port ouverts par d'autres processus que celui-ci.
 * Liste vide hors Linux, ou si /proc est illisible : l'avertissement n'est qu'une aide au diagnostic.
 */
export async function findPortConflicts(port: number, options: PortConflictOptions = {}): Promise<PortConflict[]> {
	const procRoot = options.procRoot || "/proc";
	const selfPid = options.selfPid ?? process.pid;
	const inodes = Array.from(
		new Set([...parseProcNetUdp(await readText(join(procRoot, "net", "udp")), port), ...parseProcNetUdp(await readText(join(procRoot, "net", "udp6")), port)]),
	);
	if (!inodes.length) return [];
	const owners = await socketOwners(procRoot, new Set(inodes));
	const conflicts: PortConflict[] = [];
	for (const inode of inodes) {
		const owner = owners.get(inode);
		if (owner && owner.pid === selfPid) continue;
		conflicts.push(owner ? { inode, pid: owner.pid, command: owner.command } : { inode });
	}
	return conflicts;
}

export function portConflictMessage(port: number, conflicts: PortConflict[]): string {
	const who = conflicts.map((c) => (c.pid ? `pid ${c.pid} « ${c.command || "?"} »` : "un programme d'un autre utilisateur")).join(", ");
	return (
		`[ATTENTION] Le port BACnet ${port} (UDP) est aussi ouvert par : ${who}. ` +
		`Les automates répondent sur ce port : leurs réponses peuvent arriver à l'autre programme, et les lectures de ce service échouer en ERR_TIMEOUT. ` +
		`Ne gardez qu'un programme BACnet par machine (arrêtez l'autre).`
	);
}

/**
 * Vérification répétée : un avertissement à chaque nouveau conflit (pas de répétition tant qu'il dure),
 * et un message quand le port n'est plus partagé.
 */
export function createPortConflictWatch(port: number, options: PortConflictOptions & { log?: (message: string) => void } = {}) {
	const log = options.log || ((message: string) => console.warn(message));
	let known = new Set<string>();
	return {
		async check(): Promise<PortConflict[]> {
			const conflicts = await findPortConflicts(port, options);
			const current = new Set(conflicts.map((c) => c.inode));
			if (conflicts.some((c) => !known.has(c.inode))) log(portConflictMessage(port, conflicts));
			else if (!conflicts.length && known.size) log(`[INFO] Le port BACnet ${port} (UDP) n'est plus partagé avec un autre programme.`);
			known = current;
			return conflicts;
		},
	};
}

/**
 * Surveille le port BACnet du service : au démarrage puis toutes les `BACNET_PORT_CHECK_MS` ms (60 s par défaut, 0 = jamais).
 * Ne fait rien hors Linux.
 */
export function startPortConflictWatch(port: number): void {
	if (process.platform !== "linux") return;
	const raw = Number.parseInt(process.env.BACNET_PORT_CHECK_MS || "", 10);
	const intervalMs = Number.isInteger(raw) && raw >= 0 ? raw : 60 * 1000;
	const watch = createPortConflictWatch(port);
	const run = () => watch.check().catch(() => undefined);
	run();
	if (intervalMs > 0) setInterval(run, intervalMs).unref();
}
