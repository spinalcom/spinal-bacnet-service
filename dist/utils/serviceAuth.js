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
Object.defineProperty(exports, "__esModule", { value: true });
exports.ServiceAuthenticator = exports.AUTH_RESULT_EVENT = exports.AUTH_PROOF_EVENT = exports.AUTH_CHALLENGE_EVENT = exports.AUTH_HELLO_EVENT = void 0;
exports.authModeOf = authModeOf;
exports.defaultKeyFile = defaultKeyFile;
exports.loadServiceKey = loadServiceKey;
exports.newNonce = newNonce;
exports.isNonce = isNonce;
exports.proofOf = proofOf;
exports.isValidProof = isValidProof;
exports.authenticateToService = authenticateToService;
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
const crypto_1 = require("crypto");
const fs = __importStar(require("fs"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
exports.AUTH_HELLO_EVENT = "bacnet_auth_hello";
exports.AUTH_CHALLENGE_EVENT = "bacnet_auth_challenge";
exports.AUTH_PROOF_EVENT = "bacnet_auth_proof";
exports.AUTH_RESULT_EVENT = "bacnet_auth_result";
const MIN_KEY_LENGTH = 32;
const NONCE = /^[0-9a-f]{64}$/;
/** `BACNET_SERVICE_AUTH`. Une valeur inconnue (faute de frappe) lève une erreur : elle ne doit pas désactiver le contrôle. */
function authModeOf(value = process.env.BACNET_SERVICE_AUTH) {
    const v = String(value !== null && value !== void 0 ? value : "").trim().toLowerCase();
    if (v === "")
        return "warn";
    if (v === "off" || v === "warn" || v === "required")
        return v;
    throw new Error(`BACNET_SERVICE_AUTH="${v}" inconnu : off, warn ou required attendu`);
}
function accountHome() {
    try {
        return os.userInfo().homedir || os.homedir(); // HOME peut désigner un autre compte (sudo)
    }
    catch (error) {
        return os.homedir();
    }
}
function defaultKeyFile(home = accountHome()) {
    return path.join(home, ".spinalcom", "bacnet-service.key");
}
function checkedKey(raw, origin) {
    const key = raw.trim();
    if (key.length < MIN_KEY_LENGTH)
        throw new Error(`clé trop courte dans ${origin} : ${MIN_KEY_LENGTH} caractères au moins`);
    return key;
}
/** Crée la clé si elle n'existe pas. Deux programmes qui démarrent ensemble obtiennent la même : `link` échoue si le fichier existe. */
function createKeyFile(file) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = path.join(dir, `.${path.basename(file)}.${process.pid}.${(0, crypto_1.randomBytes)(4).toString("hex")}`);
    try {
        fs.writeFileSync(temporary, (0, crypto_1.randomBytes)(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
        fs.linkSync(temporary, file);
        console.log(`[service auth] clé d'accès au service BACnet créée : ${file}`);
    }
    catch (error) {
        if ((error === null || error === void 0 ? void 0 : error.code) !== "EEXIST")
            throw error;
    }
    finally {
        fs.rmSync(temporary, { force: true });
    }
}
const warned = new Set();
function warnIfReadableByOthers(file) {
    if (process.platform === "win32" || warned.has(file))
        return;
    if ((fs.statSync(file).mode & 0o007) === 0)
        return;
    warned.add(file);
    console.warn(`[service auth] ${file} est accessible à tous les comptes de la machine : retirez ces droits (chmod o-rwx).`);
}
/** Lit la clé (relue à chaque connexion : la changer ne demande pas de recompiler ni de modifier les .env). */
function loadServiceKey(env = process.env, home) {
    var _a, _b;
    const direct = (_a = env.BACNET_SERVICE_KEY) === null || _a === void 0 ? void 0 : _a.trim();
    if (direct)
        return checkedKey(direct, "BACNET_SERVICE_KEY");
    const configured = (_b = env.BACNET_SERVICE_KEY_FILE) === null || _b === void 0 ? void 0 : _b.trim();
    const file = configured || defaultKeyFile(home);
    // fichier commun à plusieurs comptes : ses droits sont à choisir par l'intégrateur, il n'est donc pas créé ici
    if (!configured && !fs.existsSync(file))
        createKeyFile(file);
    try {
        const key = checkedKey(fs.readFileSync(file, "utf8"), file);
        warnIfReadableByOthers(file);
        return key;
    }
    catch (error) {
        if ((error === null || error === void 0 ? void 0 : error.code) === "ENOENT")
            throw new Error(`fichier de clé introuvable : ${file}`);
        if ((error === null || error === void 0 ? void 0 : error.code) === "EACCES")
            throw new Error(`fichier de clé illisible par ce compte : ${file}`);
        throw error;
    }
}
function newNonce() {
    return (0, crypto_1.randomBytes)(32).toString("hex");
}
function isNonce(value) {
    return typeof value === "string" && NONCE.test(value);
}
function proofOf(key, role, port, clientNonce, serverNonce) {
    return (0, crypto_1.createHmac)("sha256", key).update([role, port, clientNonce, serverNonce].join("|")).digest("hex");
}
function isValidProof(received, expected) {
    if (typeof received !== "string")
        return false;
    const a = Buffer.from(received);
    const b = Buffer.from(expected);
    return a.length === b.length && (0, crypto_1.timingSafeEqual)(a, b);
}
const UNKNOWN = "programme inconnu";
/** nom annoncé par le client, non vérifié : nettoyé avant d'aller dans le journal */
function cleanName(value) {
    return typeof value === "string" ? value.replace(/[^\p{L}\p{N} _.:@#-]/gu, "?").slice(0, 80) || UNKNOWN : UNKNOWN;
}
/** Côté service : retient quelles connexions ont prouvé la clé. */
class ServiceAuthenticator {
    constructor(mode, _port, _loadKey = loadServiceKey) {
        this.mode = mode;
        this._port = _port;
        this._loadKey = _loadKey;
        this._pending = new WeakMap();
        this._authenticated = new WeakSet();
        /** connexions ouvertes et déjà signalées -> nom annoncé */
        this._reported = new Map();
    }
    _key() {
        try {
            return this._loadKey();
        }
        catch (error) {
            console.error(`[service auth] ${(error === null || error === void 0 ? void 0 : error.message) || error}`);
            return null;
        }
    }
    hello(socket, data, send) {
        const clientNonce = data === null || data === void 0 ? void 0 : data.clientNonce;
        if (!isNonce(clientNonce))
            return;
        const serverNonce = newNonce();
        this._pending.set(socket, { clientNonce, serverNonce });
        const key = this.mode === "off" ? null : this._key();
        send(exports.AUTH_CHALLENGE_EVENT, { serverNonce, proof: key ? proofOf(key, "service", this._port, clientNonce, serverNonce) : "" });
    }
    proof(socket, data, send) {
        const pending = this._pending.get(socket);
        this._pending.delete(socket); // une seule tentative par défi
        const key = this.mode === "off" ? null : this._key();
        const authenticated = !!pending && !!key && isValidProof(data === null || data === void 0 ? void 0 : data.proof, proofOf(key, "client", this._port, pending.clientNonce, pending.serverNonce));
        if (authenticated) {
            this._authenticated.add(socket);
            this._reported.delete(socket);
        }
        else if (this.mode !== "off")
            this._report(socket, data === null || data === void 0 ? void 0 : data.clientId, key ? "clé absente ou différente" : "clé du service illisible");
        const reason = authenticated || this.mode === "off" ? "" : key ? "la clé de ce programme n'est pas celle du service" : "le service ne peut pas lire sa propre clé";
        send(exports.AUTH_RESULT_EVENT, { authenticated, accepted: authenticated || this.mode !== "required", reason });
    }
    /** cette connexion peut-elle utiliser le service ? Un programme sans la clé est signalé une fois par connexion. */
    allows(socket, clientId) {
        if (this.mode === "off" || this._authenticated.has(socket))
            return true;
        this._report(socket, clientId, "aucune preuve de la clé");
        return this.mode === "warn";
    }
    _report(socket, clientId, why) {
        const known = this._reported.get(socket);
        if (known !== undefined) {
            if (known === UNKNOWN)
                this._reported.set(socket, cleanName(clientId));
            return;
        }
        const name = cleanName(clientId);
        this._reported.set(socket, name);
        const outcome = this.mode === "required" ? "accès refusé" : "accepté pour l'instant (BACNET_SERVICE_AUTH=warn), serait refusé en mode required";
        console.warn(`[service auth] « ${name} » : ${why}, ${outcome}.`);
    }
    forget(socket) {
        this._reported.delete(socket);
    }
    /** pour la santé du service : programmes connectés qui n'ont pas prouvé la clé */
    status() {
        return { mode: this.mode, unauthenticated: Array.from(this._reported.values()) };
    }
}
exports.ServiceAuthenticator = ServiceAuthenticator;
function waitFor(client, event, timeoutMs, send) {
    return new Promise((resolve) => {
        const done = (data) => {
            var _a;
            clearTimeout(timer);
            (_a = client.off) === null || _a === void 0 ? void 0 : _a.call(client, event, done);
            resolve(data);
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        client.on(event, done);
        send();
    });
}
/**
 * Côté organ, à faire dès la connexion. Rend true si les deux côtés ont prouvé la clé.
 * Lève une erreur si le service refuse l'accès, ou si ce côté exige la preuve (`required`) et ne l'obtient pas.
 */
function authenticateToService(client, options) {
    return __awaiter(this, void 0, void 0, function* () {
        const { port, clientId, mode = authModeOf(), timeoutMs = 3000, loadKey = loadServiceKey, warn = console.warn } = options;
        if (mode === "off")
            return false;
        const problem = (message) => {
            if (mode === "required")
                throw new Error(`[service auth] ${message}`);
            warn(`[service auth] ${message}. Connexion acceptée pour l'instant (BACNET_SERVICE_AUTH=warn).`);
            return false;
        };
        let key = "";
        let keyError = "";
        try {
            key = loadKey();
        }
        catch (error) {
            keyError = (error === null || error === void 0 ? void 0 : error.message) || String(error);
        }
        if (keyError && mode === "required")
            return problem(keyError);
        const clientNonce = newNonce();
        const challenge = yield waitFor(client, exports.AUTH_CHALLENGE_EVENT, timeoutMs, () => client.emit(exports.AUTH_HELLO_EVENT, { clientNonce }));
        if (!isNonce(challenge === null || challenge === void 0 ? void 0 : challenge.serverNonce))
            return problem("le service BACnet ne sait pas prouver son identité : version trop ancienne, ou autre programme sur ce port");
        const { serverNonce } = challenge;
        const trusted = !!key && isValidProof(challenge.proof, proofOf(key, "service", port, clientNonce, serverNonce));
        if (!trusted && mode === "required")
            return problem("le service BACnet n'a pas prouvé qu'il a la même clé : connexion refusée");
        const proof = key ? proofOf(key, "client", port, clientNonce, serverNonce) : "";
        const result = yield waitFor(client, exports.AUTH_RESULT_EVENT, timeoutMs, () => client.emit(exports.AUTH_PROOF_EVENT, { proof, clientId }));
        if (result && result.accepted === false)
            throw new Error(`[service auth] accès refusé par le service BACnet : ${keyError || result.reason}`);
        if (keyError)
            return problem(keyError);
        if (!trusted)
            return problem("le service BACnet n'a pas prouvé qu'il a la même clé");
        if (!(result === null || result === void 0 ? void 0 : result.authenticated))
            return problem((result === null || result === void 0 ? void 0 : result.reason) || "le service BACnet n'a pas confirmé la clé");
        return true;
    });
}
//# sourceMappingURL=serviceAuth.js.map