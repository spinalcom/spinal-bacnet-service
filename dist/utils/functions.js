"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.launchBacnetService = launchBacnetService;
exports.stopBacnetService = stopBacnetService;
exports.getRequestScheduler = getRequestScheduler;
exports.handleBacnetRequest = handleBacnetRequest;
exports.isValidValue = isValidValue;
exports.isValidValueArray = isValidValueArray;
exports.sendBroadcast = sendBroadcast;
const node_ipc_1 = __importDefault(require("node-ipc"));
const constants_1 = require("./constants");
const requestScheduler_1 = require("./requestScheduler");
const BacnetUtilities_1 = __importDefault(require("./BacnetUtilities"));
const cov_1 = require("./cov");
const debug_logs_1 = require("./debug_logs");
const portConflict_1 = require("./portConflict");
const serviceAuth_1 = require("./serviceAuth");
const { exec } = require("child_process");
function convertToNumber(value) {
    const numberValue = Number(value);
    if (isNaN(numberValue)) {
        throw new Error(`Invalid port number: ${value}`);
    }
    return numberValue;
}
/** ce processus héberge le service (le port est ouvert) */
let hosting = false;
/** contrôle d'accès du service hébergé par ce processus */
let authenticator = null;
function launchBacnetService() {
    return __awaiter(this, arguments, void 0, function* (port = constants_1.DEFAULT_PORT, serviceName = constants_1.SERVICE_NAME) {
        return new Promise((resolve, reject) => __awaiter(this, void 0, void 0, function* () {
            let auth;
            try {
                port = convertToNumber(port);
                auth = new serviceAuth_1.ServiceAuthenticator((0, serviceAuth_1.authModeOf)(), port);
            }
            catch (error) {
                return reject(error);
            }
            const isAlreadyRunning = yield serverIsRunning(port);
            if (isAlreadyRunning) {
                const err = new Error(`A Bacnet service is already running on port ${port}. use a different port, or connect your client to the existing service.`);
                return reject(err);
                // printDebugLog(`Bacnet service is already running on port ${port}.`);
                // return false;
            }
            node_ipc_1.default.config.id = serviceName;
            node_ipc_1.default.config.retry = constants_1.IPC_RETRY_INTERVAL;
            node_ipc_1.default.config.silent = true; // Disable IPC logging
            let listening = false;
            node_ipc_1.default.serveNet("127.0.0.1", port, () => {
                listening = true;
                hosting = true;
                authenticator = auth;
                checkServiceKey(auth);
                node_ipc_1.default.server.on(serviceAuth_1.AUTH_HELLO_EVENT, (data, socket) => auth.hello(socket, data, (event, payload) => safeEmit(node_ipc_1.default, socket, event, payload)));
                node_ipc_1.default.server.on(serviceAuth_1.AUTH_PROOF_EVENT, (data, socket) => auth.proof(socket, data, (event, payload) => safeEmit(node_ipc_1.default, socket, event, payload)));
                node_ipc_1.default.server.on(constants_1.MESSAGE_EVENT_NAME, (data, socket) => {
                    if (!data || typeof data !== "object")
                        return; // message abîmé : il ne doit pas arrêter le service
                    if (auth.allows(socket, data._clientId))
                        return listenBacnetEvents(node_ipc_1.default, data, socket);
                    safeEmit(node_ipc_1.default, socket, `${constants_1.RESPONSE_EVENT_NAME}_${data.id}`, { status: constants_1.REQUEST_RESPONSE_STATES.error, code: "ERR_UNAUTHENTICATED", error: "accès refusé par le service BACnet : clé absente ou différente (BACNET_SERVICE_AUTH=required)" });
                });
                node_ipc_1.default.server.on(constants_1.CANCEL_EVENT_NAME, (data, socket) => {
                    if ((data === null || data === void 0 ? void 0 : data.id) && auth.allows(socket))
                        scheduler.cancel(clientKeyOf(socket), String(data.id), "cancelled");
                });
                node_ipc_1.default.server.on(constants_1.COV_EVENT_NAME, (data, socket) => __awaiter(this, void 0, void 0, function* () {
                    if (data && typeof data === "object" && auth.allows(socket, data._clientId))
                        yield listenBacnetCovEvents(node_ipc_1.default, data, socket);
                }));
                node_ipc_1.default.server.on("socket.disconnected", (socket) => {
                    auth.forget(socket);
                    const cancelled = scheduler.cancelClient(clientKeyOf(socket));
                    // ses abonnements COV : les autres organs gardent les leurs
                    void cov_1.SpinalCov.getInstance().removeSocket(socket);
                    if (cancelled)
                        (0, debug_logs_1.printDebugLog)(`[INFO] - client disconnected, ${cancelled} pending request(s) cancelled`);
                });
                console.log(`Bacnet service is listening on port ${port}...`);
                // autre programme sur le port BACnet : les réponses des automates peuvent lui arriver
                const bacnetPort = Number.parseInt(process.env.BACNET_PORT || "", 10);
                (0, portConflict_1.startPortConflictWatch)(bacnetPort > 0 && bacnetPort < 65536 ? bacnetPort : 47808);
                resolve(true);
            });
            // port pris entre la vérification et l'ouverture (autre organ plus rapide, lsof absent, autre utilisateur) :
            // échec signalé, au lieu d'une promesse jamais terminée
            node_ipc_1.default.server.on("error", (error) => {
                if (!listening)
                    reject(error);
            });
            node_ipc_1.default.server.start();
            // return true;
        }));
    });
}
/** clé créée au premier démarrage ; un problème de clé est signalé tout de suite, pas à la première connexion */
function checkServiceKey(auth) {
    if (auth.mode === "off")
        return console.warn("[service auth] contrôle d'accès désactivé (BACNET_SERVICE_AUTH=off) : tout programme de la machine peut commander les automates.");
    try {
        (0, serviceAuth_1.loadServiceKey)();
        console.log(`[service auth] contrôle d'accès au service BACnet : mode ${auth.mode}`);
    }
    catch (error) {
        console.error(`[service auth] ${error.message}${auth.mode === "required" ? " : toutes les connexions seront refusées" : ""}`);
    }
}
/**
 * Arrêt propre du service hébergé par ce processus : abonnements COV annulés, puis port libéré.
 * Sans effet si ce processus n'héberge pas le service. Ne lève jamais d'erreur.
 */
function stopBacnetService() {
    return __awaiter(this, arguments, void 0, function* (timeoutMs = 1000) {
        let result = { total: 0, cancelled: 0 };
        if (!hosting)
            return result;
        hosting = false;
        try {
            result = yield cov_1.SpinalCov.getInstance().cancelAll(timeoutMs);
        }
        catch (error) {
            (0, debug_logs_1.printDebugLog)("[WARN] - COV subscriptions not cancelled at shutdown", error.message);
        }
        try {
            node_ipc_1.default.server.stop();
        }
        catch (error) {
            (0, debug_logs_1.printDebugLog)("[WARN] - IPC server not closed", error.message);
        }
        return result;
    });
}
/** Concurrence et files réglables par variables d'environnement (voir README / CHANGELOG). */
const envInt = (name, fallback) => {
    const value = Number.parseInt(process.env[name] || "", 10);
    return Number.isInteger(value) && value > 0 ? value : fallback;
};
const scheduler = new requestScheduler_1.RequestScheduler((name, parameters) => runBacnetFunction(name, parameters), {
    maxConcurrent: envInt("BACNET_SERVICE_MAX_CONCURRENT", 24),
    maxBulk: envInt("BACNET_SERVICE_MAX_BULK", 4),
    maxDiscovery: envInt("BACNET_SERVICE_MAX_DISCOVERY", 2),
    queueTimeoutMs: envInt("BACNET_SERVICE_QUEUE_TIMEOUT_MS", 5 * 60 * 1000),
    bulkQueueTimeoutMs: envInt("BACNET_SERVICE_BULK_QUEUE_TIMEOUT_MS", 60 * 60 * 1000),
    heartbeatMs: envInt("BACNET_SERVICE_HEARTBEAT_MS", 10 * 1000),
    maxRunMs: envInt("BACNET_SERVICE_MAX_RUN_MS", 2 * 60 * 60 * 1000),
});
function getRequestScheduler() {
    return scheduler;
}
// identifiant stable par socket : sert à retrouver (et annuler) les requêtes d'un organ
const socketKeys = new WeakMap();
let socketCounter = 0;
function clientKeyOf(socket) {
    let key = socketKeys.get(socket);
    if (!key) {
        key = `socket-${++socketCounter}`;
        socketKeys.set(socket, key);
    }
    return key;
}
function safeEmit(ipc, socket, event, payload) {
    try {
        if (!socket.destroyed)
            ipc.server.emit(socket, event, payload);
    }
    catch (error) {
        (0, debug_logs_1.printDebugLog)(`[WARN] - unable to send "${event}"`, error);
    }
}
function listenBacnetEvents(ipc, data, socket) {
    const socketId = data._clientId || `${socket.remoteAddress}:${socket.remotePort}`;
    (0, debug_logs_1.printDebugLog)(`[RECEIVED] - Received "${data.name}" Bacnet request from ${socketId}`);
    const { id } = data;
    const isControl = data.name === constants_1.HELLO_REQUEST || data.name === constants_1.HEALTH_REQUEST || data.name === constants_1.CLIENT_RESET_EVENT;
    scheduler.submit({ id, name: data.name, parameters: Array.isArray(data.parameters) ? data.parameters : [], timeoutMs: data.timeoutMs }, {
        clientKey: clientKeyOf(socket),
        requestId: id,
        onProgress: (info) => safeEmit(ipc, socket, `${constants_1.PROGRESS_EVENT_NAME}_${id}`, info),
        onDone: (result) => {
            safeEmit(ipc, socket, `${constants_1.RESPONSE_EVENT_NAME}_${id}`, result);
            (0, debug_logs_1.printDebugLog)(`[SENT] - Sent response for "${data.name}" Bacnet request to ${socketId} with status ${result.status}`);
        },
    }, isControl ? "control" : undefined);
}
function listenBacnetCovEvents(ipc, data, socket) {
    return __awaiter(this, void 0, void 0, function* () {
        const socketId = data._clientId || `${socket.remoteAddress}:${socket.remotePort}`;
        (0, debug_logs_1.printDebugLog)(`[RECEIVED] - Received COV event from ${socketId}`);
        socket["socketId"] = socketId; // Attach the socketId to the socket for later reference
        cov_1.SpinalCov.getInstance().emit("message", { data, ipc, socket });
    });
}
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SERVICE_VERSION = (() => {
    try {
        return require("../../package.json").version;
    }
    catch (error) {
        return "unknown";
    }
})();
/** méthodes héritées d'EventEmitter / Object : jamais appelables par un organ */
const NOT_CALLABLE = new Set(["constructor", "emit", "on", "once", "off", "addListener", "prependListener", "prependOnceListener", "removeListener", "removeAllListeners", "setMaxListeners", "listeners", "rawListeners"]);
/** Méthodes publiques et `_getXxx` historiques uniquement (les autres `_xxx` sont des aides internes). */
function isRemotelyCallable(name) {
    if (NOT_CALLABLE.has(name))
        return false;
    return !name.startsWith("_") || name.startsWith("_get");
}
function runBacnetFunction(name, parameters) {
    return __awaiter(this, void 0, void 0, function* () {
        if (name === constants_1.HELLO_REQUEST) {
            return {
                protocol: constants_1.IPC_PROTOCOL_VERSION,
                version: SERVICE_VERSION,
                capabilities: ["deadline", "cancel", "progress", "heartbeat", "priorityQueue", "coalescing", "objectListCount", "releasePriority", "pointStatus", "pointValues", "auth"],
            };
        }
        if (name === constants_1.HEALTH_REQUEST)
            return Object.assign(Object.assign({ version: SERVICE_VERSION, uptimeS: Math.round(process.uptime()), reducedPackets: BacnetUtilities_1.default.reducedPacketDevices() }, (authenticator && { auth: authenticator.status() })), scheduler.stats());
        const fn = BacnetUtilities_1.default[name];
        if (typeof fn !== "function" || !isRemotelyCallable(name))
            throw new Error(`Bacnet utility function ${name} not found.`);
        return fn.apply(BacnetUtilities_1.default, parameters);
    });
}
/** Conservé pour compatibilité : exécution directe d'une requête, sans file. */
function handleBacnetRequest(data) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            const res = yield runBacnetFunction(data.name, data.parameters || []);
            return { status: constants_1.REQUEST_RESPONSE_STATES.success, data: res };
        }
        catch (error) {
            return { status: constants_1.REQUEST_RESPONSE_STATES.error, error: error.message };
        }
    });
}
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
function isValidValue(value) {
    return !!value && typeof value === "object" && "type" in value && "value" in value; // booléen strict (renvoyait null/undefined)
}
function isValidValueArray(arr) {
    return Array.isArray(arr) && arr.every(isValidValue);
}
function sendBroadcast(ipc, eventName, data) {
    ipc.server.broadcast(eventName, data);
}
function serverIsRunning(port) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            // Find process using the port
            const { stdout } = yield execPromise(`lsof -i:${port} -t -sTCP:LISTEN`);
            const pid = stdout.trim();
            if (!pid) {
                return false; // Port is free
            }
            return true; // Port is in use
        }
        catch (err) {
            // lsof returns error if port is free - this is normal
            return false;
        }
    });
}
function execPromise(command) {
    return new Promise((resolve, reject) => {
        exec(command, (error, stdout, stderr) => {
            if (error) {
                reject(error);
            }
            else {
                resolve({ stdout, stderr });
            }
        });
    });
}
//# sourceMappingURL=functions.js.map