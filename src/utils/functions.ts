import net from "net";
import ipc from "node-ipc";
import {
	CANCEL_EVENT_NAME,
	CLIENT_RESET_EVENT,
	COV_EVENT_NAME,
	DEFAULT_PORT,
	HEALTH_REQUEST,
	HELLO_REQUEST,
	IPC_PROTOCOL_VERSION,
	IPC_RETRY_INTERVAL,
	MESSAGE_EVENT_NAME,
	PROGRESS_EVENT_NAME,
	REQUEST_RESPONSE_STATES,
	RESPONSE_EVENT_NAME,
	SERVICE_NAME,
} from "./constants";
import { RequestScheduler } from "./requestScheduler";
import { IBacnetRequest, IBacnetResponse } from "../Interfaces/IBacnetRequest";
import BacnetUtilities from "./BacnetUtilities";
import { EventPayload, SpinalCov } from "./cov";
import { IValidValue } from "../Interfaces/IValidValue";
import { printDebugLog } from "./debug_logs";
import { startPortConflictWatch } from "./portConflict";
import { AUTH_HELLO_EVENT, AUTH_PROOF_EVENT, authModeOf, loadServiceKey, ServiceAuthenticator } from "./serviceAuth";
const { exec } = require("child_process");

function convertToNumber(value: any): number {
	const numberValue = Number(value);
	if (isNaN(numberValue)) {
		throw new Error(`Invalid port number: ${value}`);
	}
	return numberValue;
}

type NodeIpc = typeof ipc;

/** ce processus héberge le service (le port est ouvert) */
let hosting = false;
/** contrôle d'accès du service hébergé par ce processus */
let authenticator: ServiceAuthenticator | null = null;

export async function launchBacnetService(port = DEFAULT_PORT, serviceName: string = SERVICE_NAME): Promise<boolean> {
	return new Promise(async (resolve, reject) => {
		let auth: ServiceAuthenticator;
		try {
			port = convertToNumber(port);
			auth = new ServiceAuthenticator(authModeOf(), port);
		} catch (error) {
			return reject(error);
		}

		const isAlreadyRunning = await serverIsRunning(port);
		if (isAlreadyRunning) {
			const err = new Error(`A Bacnet service is already running on port ${port}. use a different port, or connect your client to the existing service.`);
			return reject(err);
			// printDebugLog(`Bacnet service is already running on port ${port}.`);
			// return false;
		}

		ipc.config.id = serviceName;
		ipc.config.retry = IPC_RETRY_INTERVAL;
		ipc.config.silent = true; // Disable IPC logging

		let listening = false;
		ipc.serveNet("127.0.0.1", port, () => {
			listening = true;
			hosting = true;
			authenticator = auth;
			checkServiceKey(auth);
			ipc.server.on(AUTH_HELLO_EVENT, (data, socket) => auth.hello(socket, data, (event, payload) => safeEmit(ipc, socket, event, payload)));
			ipc.server.on(AUTH_PROOF_EVENT, (data, socket) => auth.proof(socket, data, (event, payload) => safeEmit(ipc, socket, event, payload)));
			ipc.server.on(MESSAGE_EVENT_NAME, (data, socket) => {
				if (!data || typeof data !== "object") return; // message abîmé : il ne doit pas arrêter le service
				if (auth.allows(socket, data._clientId)) return listenBacnetEvents(ipc, data, socket);
				safeEmit(ipc, socket, `${RESPONSE_EVENT_NAME}_${data.id}`, { status: REQUEST_RESPONSE_STATES.error, code: "ERR_UNAUTHENTICATED", error: "accès refusé par le service BACnet : clé absente ou différente (BACNET_SERVICE_AUTH=required)" });
			});
			ipc.server.on(CANCEL_EVENT_NAME, (data, socket) => {
				if (data?.id && auth.allows(socket)) scheduler.cancel(clientKeyOf(socket), String(data.id), "cancelled");
			});
			ipc.server.on(COV_EVENT_NAME, async (data, socket) => {
				if (data && typeof data === "object" && auth.allows(socket, data._clientId)) await listenBacnetCovEvents(ipc, data, socket);
			});
			ipc.server.on("socket.disconnected", (socket: net.Socket) => {
				auth.forget(socket);
				const cancelled = scheduler.cancelClient(clientKeyOf(socket));
				// ses abonnements COV : les autres organs gardent les leurs
				void SpinalCov.getInstance().removeSocket(socket);
				if (cancelled) printDebugLog(`[INFO] - client disconnected, ${cancelled} pending request(s) cancelled`);
			});
			console.log(`Bacnet service is listening on port ${port}...`);
			// autre programme sur le port BACnet : les réponses des automates peuvent lui arriver
			const bacnetPort = Number.parseInt(process.env.BACNET_PORT || "", 10);
			startPortConflictWatch(bacnetPort > 0 && bacnetPort < 65536 ? bacnetPort : 47808);
			resolve(true);
		});

		// port pris entre la vérification et l'ouverture (autre organ plus rapide, lsof absent, autre utilisateur) :
		// échec signalé, au lieu d'une promesse jamais terminée
		ipc.server.on("error", (error: Error) => {
			if (!listening) reject(error);
		});
		ipc.server.start();
		// return true;
	});
}

/** clé créée au premier démarrage ; un problème de clé est signalé tout de suite, pas à la première connexion */
function checkServiceKey(auth: ServiceAuthenticator): void {
	if (auth.mode === "off") return console.warn("[service auth] contrôle d'accès désactivé (BACNET_SERVICE_AUTH=off) : tout programme de la machine peut commander les automates.");
	try {
		loadServiceKey();
		console.log(`[service auth] contrôle d'accès au service BACnet : mode ${auth.mode}`);
	} catch (error) {
		console.error(`[service auth] ${(error as Error).message}${auth.mode === "required" ? " : toutes les connexions seront refusées" : ""}`);
	}
}

/**
 * Arrêt propre du service hébergé par ce processus : abonnements COV annulés, puis port libéré.
 * Sans effet si ce processus n'héberge pas le service. Ne lève jamais d'erreur.
 */
export async function stopBacnetService(timeoutMs: number = 1000): Promise<{ total: number; cancelled: number }> {
	let result = { total: 0, cancelled: 0 };
	if (!hosting) return result;
	hosting = false;
	try {
		result = await SpinalCov.getInstance().cancelAll(timeoutMs);
	} catch (error) {
		printDebugLog("[WARN] - COV subscriptions not cancelled at shutdown", (error as Error).message);
	}
	try {
		ipc.server.stop();
	} catch (error) {
		printDebugLog("[WARN] - IPC server not closed", (error as Error).message);
	}
	return result;
}

/** Concurrence et files réglables par variables d'environnement (voir README / CHANGELOG). */
const envInt = (name: string, fallback: number) => {
	const value = Number.parseInt(process.env[name] || "", 10);
	return Number.isInteger(value) && value > 0 ? value : fallback;
};

const scheduler = new RequestScheduler((name, parameters) => runBacnetFunction(name, parameters), {
	maxConcurrent: envInt("BACNET_SERVICE_MAX_CONCURRENT", 24),
	maxBulk: envInt("BACNET_SERVICE_MAX_BULK", 4),
	maxDiscovery: envInt("BACNET_SERVICE_MAX_DISCOVERY", 2),
	queueTimeoutMs: envInt("BACNET_SERVICE_QUEUE_TIMEOUT_MS", 5 * 60 * 1000),
	bulkQueueTimeoutMs: envInt("BACNET_SERVICE_BULK_QUEUE_TIMEOUT_MS", 60 * 60 * 1000),
	heartbeatMs: envInt("BACNET_SERVICE_HEARTBEAT_MS", 10 * 1000),
	maxRunMs: envInt("BACNET_SERVICE_MAX_RUN_MS", 2 * 60 * 60 * 1000),
});

export function getRequestScheduler(): RequestScheduler {
	return scheduler;
}

// identifiant stable par socket : sert à retrouver (et annuler) les requêtes d'un organ
const socketKeys = new WeakMap<net.Socket, string>();
let socketCounter = 0;
function clientKeyOf(socket: net.Socket): string {
	let key = socketKeys.get(socket);
	if (!key) {
		key = `socket-${++socketCounter}`;
		socketKeys.set(socket, key);
	}
	return key;
}

function safeEmit(ipc: NodeIpc, socket: net.Socket, event: string, payload: any) {
	try {
		if (!socket.destroyed) ipc.server.emit(socket, event, payload);
	} catch (error) {
		printDebugLog(`[WARN] - unable to send "${event}"`, error);
	}
}

function listenBacnetEvents(ipc: NodeIpc, data: IBacnetRequest, socket: net.Socket): void {
	const socketId = data._clientId || `${socket.remoteAddress}:${socket.remotePort}`;
	printDebugLog(`[RECEIVED] - Received "${data.name}" Bacnet request from ${socketId}`);
	const { id } = data;

	const isControl = data.name === HELLO_REQUEST || data.name === HEALTH_REQUEST || data.name === CLIENT_RESET_EVENT;

	scheduler.submit(
		{ id, name: data.name, parameters: Array.isArray(data.parameters) ? data.parameters : [], timeoutMs: data.timeoutMs },
		{
			clientKey: clientKeyOf(socket),
			requestId: id,
			onProgress: (info) => safeEmit(ipc, socket, `${PROGRESS_EVENT_NAME}_${id}`, info),
			onDone: (result) => {
				safeEmit(ipc, socket, `${RESPONSE_EVENT_NAME}_${id}`, result);
				printDebugLog(`[SENT] - Sent response for "${data.name}" Bacnet request to ${socketId} with status ${result.status}`);
			},
		},
		isControl ? "control" : undefined,
	);
}

async function listenBacnetCovEvents(ipc: NodeIpc, data: EventPayload, socket: net.Socket): Promise<void> {
	const socketId = data._clientId || `${socket.remoteAddress}:${socket.remotePort}`;
	printDebugLog(`[RECEIVED] - Received COV event from ${socketId}`);
	socket["socketId"] = socketId; // Attach the socketId to the socket for later reference

	SpinalCov.getInstance().emit("message", { data, ipc, socket });
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const SERVICE_VERSION: string = (() => {
	try {
		return require("../../package.json").version;
	} catch (error) {
		return "unknown";
	}
})();

/** méthodes héritées d'EventEmitter / Object : jamais appelables par un organ */
const NOT_CALLABLE = new Set(["constructor", "emit", "on", "once", "off", "addListener", "prependListener", "prependOnceListener", "removeListener", "removeAllListeners", "setMaxListeners", "listeners", "rawListeners"]);

/** Méthodes publiques et `_getXxx` historiques uniquement (les autres `_xxx` sont des aides internes). */
function isRemotelyCallable(name: string): boolean {
	if (NOT_CALLABLE.has(name)) return false;
	return !name.startsWith("_") || name.startsWith("_get");
}

async function runBacnetFunction(name: string, parameters: any[]): Promise<any> {
	if (name === HELLO_REQUEST) {
		return {
			protocol: IPC_PROTOCOL_VERSION,
			version: SERVICE_VERSION,
			capabilities: ["deadline", "cancel", "progress", "heartbeat", "priorityQueue", "coalescing", "objectListCount", "releasePriority", "pointStatus", "pointValues", "auth"],
		};
	}
	if (name === HEALTH_REQUEST) return { version: SERVICE_VERSION, uptimeS: Math.round(process.uptime()), reducedPackets: BacnetUtilities.reducedPacketDevices(), ...(authenticator && { auth: authenticator.status() }), ...scheduler.stats() };

	const fn = (BacnetUtilities as any)[name];
	if (typeof fn !== "function" || !isRemotelyCallable(name)) throw new Error(`Bacnet utility function ${name} not found.`);
	return fn.apply(BacnetUtilities, parameters);
}

/** Conservé pour compatibilité : exécution directe d'une requête, sans file. */
async function handleBacnetRequest(data: IBacnetRequest): Promise<IBacnetResponse> {
	try {
		const res = await runBacnetFunction(data.name, data.parameters || []);
		return { status: REQUEST_RESPONSE_STATES.success, data: res };
	} catch (error: any) {
		return { status: REQUEST_RESPONSE_STATES.error, error: error.message };
	}
}
export { handleBacnetRequest };

// function serverIsRunning(port: number): Promise<boolean> {
// 	return new Promise((resolve, reject) => {
// 		const socket = new net.Socket();

// 		const cleanup = () => {
// 			socket.removeAllListeners();
// 			socket.destroy();
// 		};

// 		socket.once("connect", () => {
// 			cleanup();
// 			resolve(true);
// 		});

// 		socket.once("error", () => {
// 			cleanup();
// 			resolve(false);
// 		});

// 		socket.once("timeout", () => {
// 			cleanup();
// 			resolve(false);
// 		});

// 		socket.connect(port, "127.0.0.1");
// 	});
// }

export function isValidValue(value: any): value is IValidValue {
	return !!value && typeof value === "object" && "type" in value && "value" in value; // booléen strict (renvoyait null/undefined)
}

export function isValidValueArray(arr: any): arr is IValidValue[] {
	return Array.isArray(arr) && arr.every(isValidValue);
}

export function sendBroadcast(ipc: NodeIpc, eventName: string, data?: any): void {
	ipc.server.broadcast(eventName, data);
}

async function serverIsRunning(port: number): Promise<boolean> {
	try {
		// Find process using the port
		const { stdout } = await execPromise(`lsof -i:${port} -t -sTCP:LISTEN`);
		const pid = stdout.trim();

		if (!pid) {
			return false; // Port is free
		}

		return true; // Port is in use
	} catch (err) {
		// lsof returns error if port is free - this is normal
		return false;
	}
}

function execPromise(command: string): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		exec(command, (error, stdout, stderr) => {
			if (error) {
				reject(error);
			} else {
				resolve({ stdout, stderr });
			}
		});
	});
}
