/*
 * Accès au service BACnet (IPC local) : l'organ et le service prouvent qu'ils ont la même clé, sans l'envoyer.
 *
 *   organ   -> AUTH_HELLO     { clientNonce }
 *   service -> AUTH_CHALLENGE { serverNonce, proof }        le service prouve la clé
 *   organ   -> AUTH_PROOF     { proof, clientId }           l'organ prouve la clé
 *   service -> AUTH_RESULT    { authenticated, accepted, reason }
 *
 * preuve = HMAC-SHA256(clé, rôle | port | clientNonce | serverNonce). Le rôle empêche de renvoyer sa propre
 * preuve à l'autre côté ; le port, de relayer l'échange vers un service qui écoute ailleurs.
 *
 * Clé : BACNET_SERVICE_KEY, sinon le fichier BACNET_SERVICE_KEY_FILE, sinon ~/.spinalcom/bacnet-service.key,
 * créé au besoin et lisible par le seul compte qui l'a créé.
 */
import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const AUTH_HELLO_EVENT = "bacnet_auth_hello";
export const AUTH_CHALLENGE_EVENT = "bacnet_auth_challenge";
export const AUTH_PROOF_EVENT = "bacnet_auth_proof";
export const AUTH_RESULT_EVENT = "bacnet_auth_result";

const MIN_KEY_LENGTH = 32;
const NONCE = /^[0-9a-f]{64}$/;

/** warn : tout est accepté, les programmes sans la clé sont signalés ; required : ils sont refusés ; off : aucun contrôle */
export type ServiceAuthMode = "off" | "warn" | "required";
export type AuthRole = "service" | "client";

/** `BACNET_SERVICE_AUTH`. Une valeur inconnue (faute de frappe) lève une erreur : elle ne doit pas désactiver le contrôle. */
export function authModeOf(value: string | undefined = process.env.BACNET_SERVICE_AUTH): ServiceAuthMode {
	const v = String(value ?? "").trim().toLowerCase();
	if (v === "") return "warn";
	if (v === "off" || v === "warn" || v === "required") return v;
	throw new Error(`BACNET_SERVICE_AUTH="${v}" inconnu : off, warn ou required attendu`);
}

function accountHome(): string {
	try {
		return os.userInfo().homedir || os.homedir(); // HOME peut désigner un autre compte (sudo)
	} catch (error) {
		return os.homedir();
	}
}

export function defaultKeyFile(home: string = accountHome()): string {
	return path.join(home, ".spinalcom", "bacnet-service.key");
}

function checkedKey(raw: string, origin: string): string {
	const key = raw.trim();
	if (key.length < MIN_KEY_LENGTH) throw new Error(`clé trop courte dans ${origin} : ${MIN_KEY_LENGTH} caractères au moins`);
	return key;
}

/** Crée la clé si elle n'existe pas. Deux programmes qui démarrent ensemble obtiennent la même : `link` échoue si le fichier existe. */
function createKeyFile(file: string): void {
	const dir = path.dirname(file);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const temporary = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}`);
	try {
		fs.writeFileSync(temporary, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
		fs.linkSync(temporary, file);
		console.log(`[service auth] clé d'accès au service BACnet créée : ${file}`);
	} catch (error: any) {
		if (error?.code !== "EEXIST") throw error;
	} finally {
		fs.rmSync(temporary, { force: true });
	}
}

const warned = new Set<string>();
function warnIfReadableByOthers(file: string): void {
	if (process.platform === "win32" || warned.has(file)) return;
	if ((fs.statSync(file).mode & 0o007) === 0) return;
	warned.add(file);
	console.warn(`[service auth] ${file} est accessible à tous les comptes de la machine : retirez ces droits (chmod o-rwx).`);
}

/** Lit la clé (relue à chaque connexion : la changer ne demande pas de recompiler ni de modifier les .env). */
export function loadServiceKey(env: NodeJS.ProcessEnv = process.env, home?: string): string {
	const direct = env.BACNET_SERVICE_KEY?.trim();
	if (direct) return checkedKey(direct, "BACNET_SERVICE_KEY");

	const configured = env.BACNET_SERVICE_KEY_FILE?.trim();
	const file = configured || defaultKeyFile(home);
	// fichier commun à plusieurs comptes : ses droits sont à choisir par l'intégrateur, il n'est donc pas créé ici
	if (!configured && !fs.existsSync(file)) createKeyFile(file);
	try {
		const key = checkedKey(fs.readFileSync(file, "utf8"), file);
		warnIfReadableByOthers(file);
		return key;
	} catch (error: any) {
		if (error?.code === "ENOENT") throw new Error(`fichier de clé introuvable : ${file}`);
		if (error?.code === "EACCES") throw new Error(`fichier de clé illisible par ce compte : ${file}`);
		throw error;
	}
}

export function newNonce(): string {
	return randomBytes(32).toString("hex");
}

export function isNonce(value: unknown): value is string {
	return typeof value === "string" && NONCE.test(value);
}

export function proofOf(key: string, role: AuthRole, port: number, clientNonce: string, serverNonce: string): string {
	return createHmac("sha256", key).update([role, port, clientNonce, serverNonce].join("|")).digest("hex");
}

export function isValidProof(received: unknown, expected: string): boolean {
	if (typeof received !== "string") return false;
	const a = Buffer.from(received);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

const UNKNOWN = "programme inconnu";
/** nom annoncé par le client, non vérifié : nettoyé avant d'aller dans le journal */
function cleanName(value: unknown): string {
	return typeof value === "string" ? value.replace(/[^\p{L}\p{N} _.:@#-]/gu, "?").slice(0, 80) || UNKNOWN : UNKNOWN;
}

type Send = (event: string, payload: any) => void;

/** Côté service : retient quelles connexions ont prouvé la clé. */
export class ServiceAuthenticator {
	private _pending = new WeakMap<object, { clientNonce: string; serverNonce: string }>();
	private _authenticated = new WeakSet<object>();
	/** connexions ouvertes et déjà signalées -> nom annoncé */
	private _reported = new Map<object, string>();

	constructor(
		public readonly mode: ServiceAuthMode,
		private readonly _port: number,
		private readonly _loadKey: () => string = loadServiceKey,
	) {}

	private _key(): string | null {
		try {
			return this._loadKey();
		} catch (error: any) {
			console.error(`[service auth] ${error?.message || error}`);
			return null;
		}
	}

	hello(socket: object, data: any, send: Send): void {
		const clientNonce = data?.clientNonce;
		if (!isNonce(clientNonce)) return;
		const serverNonce = newNonce();
		this._pending.set(socket, { clientNonce, serverNonce });
		const key = this.mode === "off" ? null : this._key();
		send(AUTH_CHALLENGE_EVENT, { serverNonce, proof: key ? proofOf(key, "service", this._port, clientNonce, serverNonce) : "" });
	}

	proof(socket: object, data: any, send: Send): void {
		const pending = this._pending.get(socket);
		this._pending.delete(socket); // une seule tentative par défi
		const key = this.mode === "off" ? null : this._key();
		const authenticated = !!pending && !!key && isValidProof(data?.proof, proofOf(key, "client", this._port, pending.clientNonce, pending.serverNonce));
		if (authenticated) {
			this._authenticated.add(socket);
			this._reported.delete(socket);
		} else if (this.mode !== "off") this._report(socket, data?.clientId, key ? "clé absente ou différente" : "clé du service illisible");
		const reason = authenticated || this.mode === "off" ? "" : key ? "la clé de ce programme n'est pas celle du service" : "le service ne peut pas lire sa propre clé";
		send(AUTH_RESULT_EVENT, { authenticated, accepted: authenticated || this.mode !== "required", reason });
	}

	/** cette connexion peut-elle utiliser le service ? Un programme sans la clé est signalé une fois par connexion. */
	allows(socket: object, clientId?: unknown): boolean {
		if (this.mode === "off" || this._authenticated.has(socket)) return true;
		this._report(socket, clientId, "aucune preuve de la clé");
		return this.mode === "warn";
	}

	private _report(socket: object, clientId: unknown, why: string): void {
		const known = this._reported.get(socket);
		if (known !== undefined) {
			if (known === UNKNOWN) this._reported.set(socket, cleanName(clientId));
			return;
		}
		const name = cleanName(clientId);
		this._reported.set(socket, name);
		const outcome = this.mode === "required" ? "accès refusé" : "accepté pour l'instant (BACNET_SERVICE_AUTH=warn), serait refusé en mode required";
		console.warn(`[service auth] « ${name} » : ${why}, ${outcome}.`);
	}

	forget(socket: object): void {
		this._reported.delete(socket);
	}

	/** pour la santé du service : programmes connectés qui n'ont pas prouvé la clé */
	status(): { mode: ServiceAuthMode; unauthenticated: string[] } {
		return { mode: this.mode, unauthenticated: Array.from(this._reported.values()) };
	}
}

interface AuthClient {
	on(event: string, listener: (data: any) => void): unknown;
	off?(event: string, listener: (data: any) => void): unknown;
	emit(event: string, data?: unknown): unknown;
}

function waitFor(client: AuthClient, event: string, timeoutMs: number, send: () => void): Promise<any> {
	return new Promise((resolve) => {
		const done = (data: any) => {
			clearTimeout(timer);
			client.off?.(event, done);
			resolve(data);
		};
		const timer = setTimeout(() => done(null), timeoutMs);
		client.on(event, done);
		send();
	});
}

export interface AuthOptions {
	port: number;
	clientId: string;
	mode?: ServiceAuthMode;
	timeoutMs?: number;
	loadKey?: () => string;
	warn?: (message: string) => void;
}

/**
 * Côté organ, à faire dès la connexion. Rend true si les deux côtés ont prouvé la clé.
 * Lève une erreur si le service refuse l'accès, ou si ce côté exige la preuve (`required`) et ne l'obtient pas.
 */
export async function authenticateToService(client: AuthClient, options: AuthOptions): Promise<boolean> {
	const { port, clientId, mode = authModeOf(), timeoutMs = 3000, loadKey = loadServiceKey, warn = console.warn } = options;
	if (mode === "off") return false;
	const problem = (message: string): false => {
		if (mode === "required") throw new Error(`[service auth] ${message}`);
		warn(`[service auth] ${message}. Connexion acceptée pour l'instant (BACNET_SERVICE_AUTH=warn).`);
		return false;
	};

	let key = "";
	let keyError = "";
	try {
		key = loadKey();
	} catch (error: any) {
		keyError = error?.message || String(error);
	}
	if (keyError && mode === "required") return problem(keyError);

	const clientNonce = newNonce();
	const challenge = await waitFor(client, AUTH_CHALLENGE_EVENT, timeoutMs, () => client.emit(AUTH_HELLO_EVENT, { clientNonce }));
	if (!isNonce(challenge?.serverNonce)) return problem("le service BACnet ne sait pas prouver son identité : version trop ancienne, ou autre programme sur ce port");

	const { serverNonce } = challenge;
	const trusted = !!key && isValidProof(challenge.proof, proofOf(key, "service", port, clientNonce, serverNonce));
	if (!trusted && mode === "required") return problem("le service BACnet n'a pas prouvé qu'il a la même clé : connexion refusée");

	const proof = key ? proofOf(key, "client", port, clientNonce, serverNonce) : "";
	const result = await waitFor(client, AUTH_RESULT_EVENT, timeoutMs, () => client.emit(AUTH_PROOF_EVENT, { proof, clientId }));
	if (result && result.accepted === false) throw new Error(`[service auth] accès refusé par le service BACnet : ${keyError || result.reason}`);
	if (keyError) return problem(keyError);
	if (!trusted) return problem("le service BACnet n'a pas prouvé qu'il a la même clé");
	if (!result?.authenticated) return problem(result?.reason || "le service BACnet n'a pas confirmé la clé");
	return true;
}
