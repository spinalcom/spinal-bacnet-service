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
exports.isValidValue = isValidValue;
exports.isValidValueArray = isValidValueArray;
exports.sendBroadcast = sendBroadcast;
const node_ipc_1 = __importDefault(require("node-ipc"));
const constants_1 = require("./constants");
const BacnetUtilities_1 = __importDefault(require("./BacnetUtilities"));
const cov_1 = require("./cov");
const debug_logs_1 = require("./debug_logs");
const { exec } = require("child_process");
function convertToNumber(value) {
    const numberValue = Number(value);
    if (isNaN(numberValue)) {
        throw new Error(`Invalid port number: ${value}`);
    }
    return numberValue;
}
function launchBacnetService() {
    return __awaiter(this, arguments, void 0, function* (port = constants_1.DEFAULT_PORT, serviceName = constants_1.SERVICE_NAME) {
        return new Promise((resolve, reject) => __awaiter(this, void 0, void 0, function* () {
            port = convertToNumber(port);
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
            node_ipc_1.default.serveNet("127.0.0.1", port, () => {
                node_ipc_1.default.server.on(constants_1.MESSAGE_EVENT_NAME, (data, socket) => __awaiter(this, void 0, void 0, function* () { return listenBacnetEvents(node_ipc_1.default, data, socket); }));
                node_ipc_1.default.server.on(constants_1.COV_EVENT_NAME, (data, socket) => __awaiter(this, void 0, void 0, function* () { return listenBacnetCovEvents(node_ipc_1.default, data, socket); }));
                console.log(`Bacnet service is listening on port ${port}...`);
                resolve(true);
            });
            node_ipc_1.default.server.start();
            // return true;
        }));
    });
}
function listenBacnetEvents(ipc, data, socket) {
    return __awaiter(this, void 0, void 0, function* () {
        const socketId = data._clientId || `${socket.remoteAddress}:${socket.remotePort}`;
        (0, debug_logs_1.printDebugLog)(`[RECEIVED] - Received "${data.name}" Bacnet request from ${socketId}`);
        const { id } = data;
        const result = yield handleBacnetRequest(data);
        ipc.server.emit(socket, `${constants_1.RESPONSE_EVENT_NAME}_${id}`, result);
        (0, debug_logs_1.printDebugLog)(`[SENT] - Sent response for "${data.name}" Bacnet request to ${socketId} with status ${result.status}`);
        // if (result.data.isReset) {
        // 	printDebugLog(`[INFO] - Bacnet client reseted`);
        // 	// sendBroadcast(ipc, "bacnet_client_reseted", { message: "Bacnet client has been reset" });
        // }
    });
}
function listenBacnetCovEvents(ipc, data, socket) {
    return __awaiter(this, void 0, void 0, function* () {
        const socketId = data._clientId || `${socket.remoteAddress}:${socket.remotePort}`;
        (0, debug_logs_1.printDebugLog)(`[RECEIVED] - Received COV event from ${socketId}`);
        socket["socketId"] = socketId; // Attach the socketId to the socket for later reference
        cov_1.SpinalCov.getInstance().emit("message", { data, ipc, socket });
    });
}
function handleBacnetRequest(data) {
    return __awaiter(this, void 0, void 0, function* () {
        try {
            const { name, parameters } = data;
            const functionExists = BacnetUtilities_1.default[name] && typeof BacnetUtilities_1.default[name] === "function";
            if (!functionExists)
                throw new Error(`Bacnet utility function ${name} not found.`);
            const res = yield BacnetUtilities_1.default[name](...parameters);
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