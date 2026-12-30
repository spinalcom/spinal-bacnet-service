"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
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
/* Accès au service BACnet : preuve mutuelle de la clé, modes off / warn / required, fichier de clé. */
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const serviceAuth_1 = require("../utils/serviceAuth");
const KEY = "a".repeat(64);
const OTHER = "b".repeat(64);
const PORT = 47810;
node_test_1.mock.method(console, "warn", () => undefined);
node_test_1.mock.method(console, "error", () => undefined);
node_test_1.mock.method(console, "log", () => undefined);
/** relie un organ et un service sans réseau */
function link(server, socket, spy = (_e, d) => d) {
    const listeners = new Map();
    const toClient = (event, data) => setImmediate(() => { var _a; return (_a = listeners.get(event)) === null || _a === void 0 ? void 0 : _a.forEach((l) => l(spy(event, data))); });
    return {
        on: (event, l) => (listeners.get(event) || listeners.set(event, new Set()).get(event)).add(l),
        off: (event, l) => { var _a; return (_a = listeners.get(event)) === null || _a === void 0 ? void 0 : _a.delete(l); },
        emit: (event, data) => {
            const sent = spy(event, data);
            if (event === serviceAuth_1.AUTH_HELLO_EVENT)
                server.hello(socket, sent, toClient);
            if (event === serviceAuth_1.AUTH_PROOF_EVENT)
                server.proof(socket, sent, toClient);
        },
    };
}
const connect = (serverMode_1, serverKey_1, clientMode_1, clientKey_1, ...args_1) => __awaiter(void 0, [serverMode_1, serverKey_1, clientMode_1, clientKey_1, ...args_1], void 0, function* (serverMode, serverKey, clientMode, clientKey, extra = {}) {
    var _a;
    const server = new serviceAuth_1.ServiceAuthenticator(serverMode, PORT, () => serverKey);
    const socket = {};
    const warnings = [];
    const result = yield (0, serviceAuth_1.authenticateToService)(link(server, socket, extra.spy), { port: (_a = extra.port) !== null && _a !== void 0 ? _a : PORT, clientId: "organ", mode: clientMode, timeoutMs: 100, loadKey: () => clientKey, warn: (m) => warnings.push(m) }).catch((e) => e.message);
    return { result, allowed: server.allows(socket), warnings, status: server.status() };
});
(0, node_test_1.test)("même clé : accès accordé dans tous les modes, sans avertissement, et la clé n'est jamais envoyée", () => __awaiter(void 0, void 0, void 0, function* () {
    const seen = [];
    for (const mode of ["warn", "required"]) {
        const r = yield connect(mode, KEY, mode, KEY, { spy: (e, d) => (seen.push(e + JSON.stringify(d)), d) });
        strict_1.default.deepEqual([r.result, r.allowed, r.warnings.length, r.status.unauthenticated], [true, true, 0, []]);
    }
    strict_1.default.ok(seen.length === 8 && seen.every((m) => !m.includes(KEY)));
}));
(0, node_test_1.test)("clé différente : signalée en mode warn, refusée des deux côtés en mode required", () => __awaiter(void 0, void 0, void 0, function* () {
    const warn = yield connect("warn", KEY, "warn", OTHER);
    strict_1.default.deepEqual([warn.result, warn.allowed, warn.warnings.length, warn.status.unauthenticated], [false, true, 1, ["organ"]]);
    const refusedByService = yield connect("required", KEY, "warn", OTHER);
    strict_1.default.match(String(refusedByService.result), /accès refusé/);
    strict_1.default.equal(refusedByService.allowed, false);
    strict_1.default.match(String((yield connect("warn", KEY, "required", OTHER)).result), /n'a pas prouvé/, "faux service refusé par l'organ");
}));
(0, node_test_1.test)("échange relayé depuis un autre port : refusé", () => __awaiter(void 0, void 0, void 0, function* () {
    strict_1.default.match(String((yield connect("required", KEY, "required", KEY, { port: PORT + 1 })).result), /n'a pas prouvé/);
}));
(0, node_test_1.test)("service sans réponse (ancienne version) : accepté en warn, refusé en required", () => __awaiter(void 0, void 0, void 0, function* () {
    const silent = { on: () => undefined, off: () => undefined, emit: () => undefined };
    const options = { port: PORT, clientId: "organ", timeoutMs: 20, loadKey: () => KEY, warn: () => undefined };
    strict_1.default.equal(yield (0, serviceAuth_1.authenticateToService)(silent, Object.assign(Object.assign({}, options), { mode: "warn" })), false);
    yield strict_1.default.rejects((0, serviceAuth_1.authenticateToService)(silent, Object.assign(Object.assign({}, options), { mode: "required" })), /version trop ancienne/);
}));
(0, node_test_1.test)("preuve rejouée, réfléchie, sans défi ou mal formée : refusée", () => {
    const server = new serviceAuth_1.ServiceAuthenticator("required", PORT, () => KEY);
    const last = {};
    const send = (event, data) => (last[event] = data);
    const socket = {};
    const clientNonce = (0, serviceAuth_1.newNonce)();
    server.proof(socket, { proof: (0, serviceAuth_1.proofOf)(KEY, "client", PORT, clientNonce, "") }, send);
    strict_1.default.equal(last[serviceAuth_1.AUTH_RESULT_EVENT].authenticated, false, "sans défi");
    server.hello(socket, { clientNonce }, send);
    const first = last[serviceAuth_1.AUTH_CHALLENGE_EVENT];
    server.proof(socket, { proof: first.proof }, send);
    strict_1.default.equal(last[serviceAuth_1.AUTH_RESULT_EVENT].authenticated, false, "preuve du service renvoyée");
    const good = (0, serviceAuth_1.proofOf)(KEY, "client", PORT, clientNonce, first.serverNonce);
    server.proof(socket, { proof: good }, send);
    strict_1.default.equal(last[serviceAuth_1.AUTH_RESULT_EVENT].authenticated, false, "une seule tentative par défi");
    server.hello(socket, { clientNonce }, send);
    server.proof(socket, { proof: good }, send);
    strict_1.default.equal(last[serviceAuth_1.AUTH_RESULT_EVENT].authenticated, false, "ancienne preuve");
    for (const bad of [null, undefined, 3, "x", { clientNonce: 1 }, { proof: {}, clientId: {} }]) {
        server.hello(socket, bad, send);
        server.proof(socket, bad, send);
    }
    strict_1.default.equal(server.allows(socket), false);
    server.forget(socket);
    strict_1.default.deepEqual(server.status().unauthenticated, []);
});
(0, node_test_1.test)("mode : warn par défaut ; une faute de frappe ne désactive pas le contrôle", () => {
    strict_1.default.equal((0, serviceAuth_1.authModeOf)(""), "warn");
    strict_1.default.equal((0, serviceAuth_1.authModeOf)(" Required "), "required");
    strict_1.default.throws(() => (0, serviceAuth_1.authModeOf)("requird"), /inconnu/);
});
(0, node_test_1.test)("fichier de clé : créé une fois, réservé au compte, commun aux programmes suivants", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "bacnet-key-"));
    try {
        const key = (0, serviceAuth_1.loadServiceKey)({}, home);
        strict_1.default.match(key, /^[0-9a-f]{64}$/);
        strict_1.default.equal((0, serviceAuth_1.loadServiceKey)({}, home), key);
        const file = (0, serviceAuth_1.defaultKeyFile)(home);
        if (process.platform !== "win32") {
            strict_1.default.equal(fs.statSync(file).mode & 0o777, 0o600);
            strict_1.default.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
        }
        strict_1.default.deepEqual(fs.readdirSync(path.dirname(file)), ["bacnet-service.key"], "pas de fichier temporaire laissé");
        strict_1.default.equal((0, serviceAuth_1.loadServiceKey)({ BACNET_SERVICE_KEY_FILE: file }, "/inexistant"), key);
        strict_1.default.equal((0, serviceAuth_1.loadServiceKey)({ BACNET_SERVICE_KEY: OTHER, BACNET_SERVICE_KEY_FILE: file }), OTHER);
        strict_1.default.throws(() => (0, serviceAuth_1.loadServiceKey)({ BACNET_SERVICE_KEY_FILE: path.join(home, "absent") }), /introuvable/);
        strict_1.default.throws(() => (0, serviceAuth_1.loadServiceKey)({ BACNET_SERVICE_KEY: "court" }), /trop courte/);
    }
    finally {
        fs.rmSync(home, { recursive: true });
    }
});
//# sourceMappingURL=service-auth.test.js.map