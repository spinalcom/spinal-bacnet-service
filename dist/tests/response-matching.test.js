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
 * Une réponse arrivée après son délai ne doit pas être prise pour celle d'une demande plus récente qui a repris
 * son numéro (avant : variable enregistrée avec le nom de l'automate), et un nom perdu doit être relu.
 */
const node_test_1 = __importStar(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const BacnetUtilities_1 = __importDefault(require("../utils/BacnetUtilities"));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Bacnet = require("bacstack");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const services = require("bacstack/lib/services");
const ALL = 0xffffffff;
const NAME = 77;
const DEVICE = { type: 8, instance: 1 };
const POINT = { type: 3, instance: 5 };
const text = (value) => [{ type: 7, value }];
/** client dont les paquets envoyés sont gardés ; `ack` simule l'arrivée d'une réponse */
function withClient(run) {
    return __awaiter(this, void 0, void 0, function* () {
        const client = new Bacnet({ port: 47983, interface: "127.0.0.1", apduTimeout: 150 });
        client._transport.send = (_b, _o, _r, cb) => cb && cb();
        client._segmentAckResponse = () => undefined;
        const ack = (service, body, segment) => {
            var _c, _d;
            const b = { buffer: Buffer.alloc(1400), offset: 0 };
            body(b);
            const id = Number(Object.keys(client._invokeStore)[0]);
            const type = 0x30 | (segment ? 8 | (segment.more ? 4 : 0) : 0);
            const payload = b.buffer.slice((_c = segment === null || segment === void 0 ? void 0 : segment.from) !== null && _c !== void 0 ? _c : 0, (_d = segment === null || segment === void 0 ? void 0 : segment.to) !== null && _d !== void 0 ? _d : b.offset);
            const apdu = Buffer.concat([Buffer.from(segment ? [type, id, segment.number, 16, service] : [type, id, service]), payload]);
            client._handlePdu("10.0.0.1", type, apdu, 0, apdu.length, null, undefined);
        };
        try {
            yield run(client, ack);
        }
        finally {
            client.close();
        }
    });
}
const rp = (object, property, value, index = ALL) => (b) => services.readProperty.encodeAcknowledge(b, object, property, index, text(value));
const rpm = (...objects) => (b) => services.readPropertyMultiple.encodeAcknowledge(b, objects.map(([objectId, id, value]) => ({ objectId, values: [{ property: { id, index: ALL }, value: text(value) }] })));
const read = (client, object, property, options = {}) => new Promise((resolve, reject) => client.readProperty("10.0.0.1", null, object, property, options, (e, d) => (e ? reject(e) : resolve(d))));
const readMany = (client, requests) => new Promise((resolve, reject) => client.readPropertyMultiple("10.0.0.1", null, requests, (e, d) => (e ? reject(e) : resolve(d))));
(0, node_test_1.default)("ReadProperty : réponse d'un autre objet, d'une autre propriété ou d'un autre index ignorée", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient((client, ack) => __awaiter(void 0, void 0, void 0, function* () {
        const point = read(client, POINT, NAME);
        ack(12, rp(DEVICE, NAME, "AUTOMATE"));
        ack(12, rp(POINT, 28, "description"));
        ack(12, rp(POINT, NAME, "élément", 3));
        ack(12, rp(POINT, NAME, "VARIABLE"));
        strict_1.default.equal((yield point).values[0].value, "VARIABLE");
        const element = read(client, DEVICE, 76, { arrayIndex: 6 });
        ack(12, rp(DEVICE, 76, "5e", 5));
        ack(12, rp(DEVICE, 76, "6e", 6));
        strict_1.default.equal((yield element).values[0].value, "6e");
    }));
}));
(0, node_test_1.default)("ReadProperty : seule une mauvaise réponse arrive, la demande expire au lieu de rendre une donnée fausse", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient((client, ack) => __awaiter(void 0, void 0, void 0, function* () {
        const point = read(client, POINT, NAME);
        ack(12, rp(DEVICE, NAME, "AUTOMATE"));
        yield strict_1.default.rejects(point, /ERR_TIMEOUT/);
    }));
}));
(0, node_test_1.default)("instance générique 4194303 : l'automate répond avec son propre numéro", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient((client, ack) => __awaiter(void 0, void 0, void 0, function* () {
        const device = read(client, { type: 8, instance: 4194303 }, NAME);
        ack(12, rp({ type: 8, instance: 208 }, NAME, "AUTOMATE"));
        strict_1.default.equal((yield device).values[0].value, "AUTOMATE");
    }));
}));
(0, node_test_1.default)("ReadPropertyMultiple : réponse d'un autre paquet ignorée ; groupe de propriétés ALL accepté", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient((client, ack) => __awaiter(void 0, void 0, void 0, function* () {
        const other = { type: 3, instance: 6 };
        const values = readMany(client, [POINT, other].map((objectId) => ({ objectId, properties: [{ id: NAME }] })));
        ack(14, rpm([POINT, NAME, "faux"], [{ type: 3, instance: 99 }, NAME, "faux"]));
        ack(14, rpm([POINT, 28, "faux"], [other, 28, "faux"]));
        ack(14, rpm([POINT, NAME, "A"], [other, NAME, "B"]));
        strict_1.default.deepEqual((yield values).values.map((v) => v.values[0].value[0].value), ["A", "B"]);
        const all = readMany(client, [{ objectId: POINT, properties: [{ id: 8 }] }]);
        ack(14, rpm([POINT, NAME, "A"]));
        strict_1.default.equal((yield all).values.length, 1);
    }));
}));
(0, node_test_1.default)("réponse segmentée d'une ancienne demande : ne bloque pas l'assemblage de la bonne", () => __awaiter(void 0, void 0, void 0, function* () {
    yield withClient((client, ack) => __awaiter(void 0, void 0, void 0, function* () {
        const point = read(client, POINT, NAME);
        ack(12, rp(DEVICE, NAME, "AUTOMATE_AUTOMATE"), { number: 0, more: true, from: 0, to: 12 });
        ack(12, rp(POINT, NAME, "VARIABLE_LONGUE"), { number: 0, more: true, from: 0, to: 12 });
        ack(12, rp(POINT, NAME, "VARIABLE_LONGUE"), { number: 1, more: false, from: 12 });
        strict_1.default.equal((yield point).values[0].value, "VARIABLE_LONGUE");
    }));
}));
/** automate factice : `answer(object, property)` rend la valeur, undefined (erreur) ou "timeout" */
function details(count_1, answer_1) {
    return __awaiter(this, arguments, void 0, function* (count, answer, supportsRpm = true) {
        const utilities = BacnetUtilities_1.default;
        const attempts = new Map();
        const nameOf = (instance) => {
            const attempt = (attempts.get(instance) || 0) + 1;
            attempts.set(instance, attempt);
            return answer(instance, attempt);
        };
        const mocks = [
            node_test_1.mock.method(utilities, "deviceIsAvailable", () => __awaiter(this, void 0, void 0, function* () { return true; })),
            node_test_1.mock.method(utilities, "deviceSupportsRpm", () => __awaiter(this, void 0, void 0, function* () { return supportsRpm; })),
            node_test_1.mock.method(utilities, "readPropertyMultiple", (_a, _s, requests) => __awaiter(this, void 0, void 0, function* () {
                return ({
                    values: requests
                        .map(({ objectId }) => ({ objectId, name: nameOf(objectId.instance) }))
                        .filter(({ name }) => name !== "absent")
                        .map(({ objectId, name }) => ({ objectId, values: [{ id: NAME, value: name === undefined ? [{ type: 105, value: { errorClass: 2, errorCode: 0 } }] : text(name) }] })),
                });
            })),
            node_test_1.mock.method(utilities, "readProperty", (_a, _s, objectId, property) => __awaiter(this, void 0, void 0, function* () {
                const name = property === NAME ? nameOf(objectId.instance) : "valeur";
                if (name === undefined || name === "absent")
                    throw new Error("ERR_TIMEOUT");
                return { objectId, property: { id: property }, values: [{ id: property, value: text(name) }] };
            })),
        ];
        try {
            const objects = Array.from({ length: count }, (_, instance) => ({ type: 3, instance }));
            const result = yield utilities._getObjectDetail({ address: "10.0.0.1", deviceId: 1 }, objects);
            return { names: result.map((d) => d.object_name), reads: Array.from(attempts.values()).reduce((a, b) => a + b, 0) };
        }
        finally {
            mocks.forEach((m) => m.mock.restore());
        }
    });
}
(0, node_test_1.default)("nom perdu ou objet absent de la réponse : relu", () => __awaiter(void 0, void 0, void 0, function* () {
    const { names } = yield details(12, (instance, attempt) => (attempt > 1 ? `V${instance}` : instance === 3 ? undefined : instance === 7 ? "absent" : `V${instance}`));
    strict_1.default.deepEqual([...names].sort(), Array.from({ length: 12 }, (_, i) => `V${i}`).sort());
}));
(0, node_test_1.default)("aucune relecture quand tous les noms sont là", () => __awaiter(void 0, void 0, void 0, function* () {
    strict_1.default.equal((yield details(12, (instance) => `V${instance}`)).reads, 12);
}));
(0, node_test_1.default)("noms jamais lisibles : la lecture aboutit et n'insiste pas sur un automate muet", () => __awaiter(void 0, void 0, void 0, function* () {
    const { names, reads } = yield details(40, (instance) => (instance < 30 ? undefined : `V${instance}`));
    strict_1.default.equal(names.filter((n) => /^V/.test(n)).length, 10);
    strict_1.default.equal(reads, 40 + 3);
}));
//# sourceMappingURL=response-matching.test.js.map