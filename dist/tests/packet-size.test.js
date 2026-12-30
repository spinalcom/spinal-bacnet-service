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
/*
 * Réponses de ~1500 octets perdues par le réseau (VPN, tunnel) : le service doit repasser à des paquets
 * de 1024 octets au lieu de conclure que l'automate ne répond pas.
 */
const node_test_1 = __importStar(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
const OCTETS_1024 = 4;
const OBJECT_LIST = 76;
const PRESENT_VALUE = 85;
const DEVICE = { type: 8, instance: 1 };
/** client factice : en mode "lossy", seules les réponses limitées à 1024 octets arrivent */
function fakeClient(mode) {
    const sizes = [];
    const state = { mode };
    const answer = (options, callback) => {
        sizes.push(options === null || options === void 0 ? void 0 : options.maxApdu);
        const lost = state.mode === "offline" || (state.mode === "lossy" && (options === null || options === void 0 ? void 0 : options.maxApdu) !== OCTETS_1024);
        setImmediate(() => (lost ? callback(new Error("ERR_TIMEOUT")) : callback(null, { values: [] })));
    };
    return {
        sizes,
        state,
        readProperty: (_a, _s, _o, _p, options, callback) => answer(options, callback),
        readPropertyMultiple: (_a, _s, _r, ...rest) => answer(rest.length > 1 ? rest[0] : undefined, rest[rest.length - 1]),
    };
}
function withClient(mode, run) {
    return __awaiter(this, void 0, void 0, function* () {
        const client = fakeClient(mode);
        const getClient = node_test_1.mock.method(BacnetUtilities_1.default, "getClient", () => client);
        BacnetUtilities_1.default._packetLimits.clear();
        try {
            yield run(client);
        }
        finally {
            getClient.mock.restore();
            BacnetUtilities_1.default._packetLimits.clear();
        }
    });
}
const detail = (count) => Array.from({ length: count }, (_, instance) => ({ objectId: { type: 0, instance }, properties: [77, PRESENT_VALUE, 28, 79, 117, 65, 69, 4].map((id) => ({ id })) }));
const values = (count) => Array.from({ length: count }, (_, instance) => ({ objectId: { type: 0, instance }, properties: [{ id: PRESENT_VALUE }] }));
(0, node_test_1.default)("liste d'objets perdue : relue en 1024 octets, puis limite retenue pour cet automate seulement", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient("lossy", (client) => __awaiter(void 0, void 0, void 0, function* () {
        yield BacnetUtilities_1.default.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST);
        strict_1.default.deepEqual(client.sizes, [undefined, OCTETS_1024]);
        yield BacnetUtilities_1.default.readPropertyMultiple("10.0.0.1", "", detail(10));
        yield BacnetUtilities_1.default.readPropertyMultiple("10.0.0.1", null, values(50));
        strict_1.default.deepEqual(client.sizes.slice(2), [OCTETS_1024, OCTETS_1024], "plus de délai perdu ensuite");
        strict_1.default.deepEqual(BacnetUtilities_1.default.reducedPacketDevices(), [{ address: "10.0.0.1", maxBytes: 1024 }], "signalé dans la santé du service");
        yield BacnetUtilities_1.default.readPropertyMultiple("10.0.0.2", "", detail(10));
        strict_1.default.deepEqual(client.sizes.slice(4), [undefined, OCTETS_1024], "un autre automate est jugé séparément");
    }));
}));
(0, node_test_1.default)("automates derrière un même routeur : limite propre à chaque adresse SADR", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient("lossy", (client) => __awaiter(void 0, void 0, void 0, function* () {
        yield BacnetUtilities_1.default.readProperty("10.0.0.1", { net: 5, adr: [1] }, DEVICE, OBJECT_LIST);
        yield BacnetUtilities_1.default.readProperty("10.0.0.1", { net: 5, adr: [2] }, DEVICE, OBJECT_LIST);
        strict_1.default.deepEqual(client.sizes, [undefined, OCTETS_1024, undefined, OCTETS_1024]);
    }));
}));
(0, node_test_1.default)("réseau sain : paquets de taille normale", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient("healthy", (client) => __awaiter(void 0, void 0, void 0, function* () {
        yield BacnetUtilities_1.default.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST);
        yield BacnetUtilities_1.default.readPropertyMultiple("10.0.0.1", "", detail(10));
        strict_1.default.deepEqual(client.sizes, [undefined, undefined]);
    }));
}));
(0, node_test_1.default)("petites lectures : aucun nouvel essai, un automate éteint ne ralentit pas le polling", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient("offline", (client) => __awaiter(void 0, void 0, void 0, function* () {
        yield strict_1.default.rejects(BacnetUtilities_1.default.readProperty("10.0.0.1", "", DEVICE, 77), /ERR_TIMEOUT/);
        yield strict_1.default.rejects(BacnetUtilities_1.default.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST, { arrayIndex: 3 }), /ERR_TIMEOUT/);
        yield strict_1.default.rejects(BacnetUtilities_1.default.readPropertyMultiple("10.0.0.1", "", values(50)), /ERR_TIMEOUT/);
        strict_1.default.equal(client.sizes.length, 3);
    }));
}));
(0, node_test_1.default)("automate muet : un seul nouvel essai, pas répété à chaque lecture, et rien n'est retenu à tort", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient("offline", (client) => __awaiter(void 0, void 0, void 0, function* () {
        yield strict_1.default.rejects(BacnetUtilities_1.default.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST), /ERR_TIMEOUT/);
        strict_1.default.equal(client.sizes.length, 2);
        yield strict_1.default.rejects(BacnetUtilities_1.default.readPropertyMultiple("10.0.0.1", "", detail(10)), /ERR_TIMEOUT/);
        strict_1.default.equal(client.sizes.length, 3);
        client.state.mode = "healthy";
        yield BacnetUtilities_1.default.readProperty("10.0.0.1", "", DEVICE, OBJECT_LIST);
        strict_1.default.equal(client.sizes[3], undefined, "taille normale au retour de l'automate");
    }));
}));
(0, node_test_1.default)("refus de l'automate (erreur BACnet) : aucun nouvel essai", () => __awaiter(void 0, void 0, void 0, function* () {
    const readProperty = node_test_1.mock.fn((...args) => args[5](new Error("BacnetError - Class:2 - Code:42")));
    const getClient = node_test_1.mock.method(BacnetUtilities_1.default, "getClient", () => ({ readProperty }));
    try {
        yield strict_1.default.rejects(BacnetUtilities_1.default.readProperty("10.0.0.9", "", DEVICE, OBJECT_LIST), /Code:42/);
        strict_1.default.equal(readProperty.mock.callCount(), 1);
    }
    finally {
        getClient.mock.restore();
    }
}));
//# sourceMappingURL=packet-size.test.js.map